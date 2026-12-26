import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRecordDb } from './fixtures/personnelRecordDb';
import { ORG, SUBJECT, HR, CLIENT_ROLE, VIEWERS, viewerOf, seedRecordOrg, fullUserRow } from './fixtures/personnelRecordSeed';
import type { PersonnelChange, PersonnelRecord } from '../types';

// =============================================================================
// A rank change's reason
// =============================================================================
// The member's file requires a reason when a save moves the rank (lib/db/users.ts, tests/usersPersonnelHistory.test.ts); here:
// the reason's shape (rankReasonOf, 066's CHECK of 1 to 500 characters), the history row it makes (planRecordEvent: on a rank
// line alone), and the REAL record reader over the PostgREST-shaped fake carrying it on the rank line it belongs to, never on
// another; and only for the member and the conduct readers, since a carried-out demotion's line has none.

const h = vi.hoisted(() => ({
    db: null as unknown as ReturnType<typeof import('./fixtures/personnelRecordDb').makeRecordDb>,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.db.client.from(t), channel: () => ({ httpSend: async () => ({ success: true }) }), removeChannel: () => undefined },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    moduleSwitchOf: async () => true,
}));
// The writers' side effects the record fake does not hold (the end-to-end case below drives the real updateUser).
vi.mock('../lib/db/sanctions', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/sanctions')>()),
    answerMatchingSanctions: async () => 0,
}));
vi.mock('../lib/discord', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/discord')>()),
    pushDiscordRolesForUser: async () => undefined,
}));

const { getPersonnelRecord } = await import('../lib/db/memberRecord');
const { USER_SELECT_QUERY, updateUser } = await import('../lib/db/users');
const { planRecordEvent } = await import('../lib/db/personnelChanges');
const { rankReasonOf, RANK_REASON_MAX } = await import('../lib/memberProfile');

const REASON = 'Led the evacuation at Yela-7c4.';

describe('rankReasonOf: what 066 stores', () => {
    it.each([['no value', undefined], ['null', null], ['a number', 42], ['blank', '   '], ['only a NUL', '\u0000']])('%s is missing', (_l, v) => {
        expect(rankReasonOf(v)).toEqual({ ok: false, why: 'missing' });
    });

    it('trimmed, a NUL and a lone surrogate dropped (Postgres text cannot hold them)', () => {
        expect(rankReasonOf(`  Led\u0000 the\uD800 way  `)).toEqual({ ok: true, reason: 'Led the way' });
    });

    it(`at most ${RANK_REASON_MAX} characters, counted as char_length counts them`, () => {
        expect(rankReasonOf('x'.repeat(500))).toEqual({ ok: true, reason: 'x'.repeat(500) });
        expect(rankReasonOf('\u{1F680}'.repeat(500))).toEqual({ ok: true, reason: '\u{1F680}'.repeat(500) });
        expect(rankReasonOf('x'.repeat(501))).toEqual({ ok: false, why: 'long' });
    });
});

describe('planRecordEvent: the reason rides a rank line alone', () => {
    const change = (over: Partial<PersonnelChange> = {}): PersonnelChange => ({
        organizationId: ORG, userId: SUBJECT, kind: 'rank', fromLabel: 'Private', toLabel: 'Corporal', fromId: 1, toId: 2,
        actorUserId: 99, source: 'admin', ...over,
    });

    it('a rank change with a reason writes it', () => {
        const p = planRecordEvent(change({ reason: `  ${REASON}  ` }));
        expect(p).toMatchObject({ ok: true, row: { kind: 'rank', reason: REASON } });
    });

    it('a change with none writes the row as (no reason key at all)', () => {
        for (const reason of [undefined, null]) {
            const p = planRecordEvent(change({ reason }));
            expect(p.ok && 'reason' in p.row).toBe(false);
        }
    });

    it('a reason on another kind, or one out of shape, is malformed', () => {
        expect(planRecordEvent(change({ kind: 'unit', unitMove: { fromUnitId: 1, toUnitId: 2 }, reason: REASON }))).toMatchObject({ ok: false, why: 'malformed', detail: 'reason' });
        expect(planRecordEvent(change({ reason: 'x'.repeat(501) }))).toMatchObject({ ok: false, why: 'malformed', detail: 'reason' });
        expect(planRecordEvent(change({ reason: '  ' }))).toMatchObject({ ok: false, why: 'malformed', detail: 'reason' });
    });
});

describe("the record's history carries a rank line's reason", () => {
    const read = async (viewerRow: Record<string, unknown>): Promise<PersonnelRecord> => {
        const rec = await getPersonnelRecord(ORG, SUBJECT, viewerOf(viewerRow), { clientRoleId: CLIENT_ROLE });
        if (!rec) throw new Error('expected a record');
        return JSON.parse(JSON.stringify(rec)) as PersonnelRecord;
    };
    const line = (rec: PersonnelRecord, id: string) => (rec.events.state === 'ok' ? rec.events.data.find((e) => e.id === id) : undefined);

    beforeEach(() => {
        h.db = makeRecordDb();
        seedRecordOrg(h.db.state, USER_SELECT_QUERY);
        const events = h.db.state.tables.member_record_events as Array<Record<string, unknown>>;
        const base = { organization_id: ORG, user_id: SUBJECT, seat: null, field: null, actor_user_id: 99, actor_system: null, source: 'admin' };
        events.push(
            { ...base, id: 'r66', kind: 'rank', from_label: 'Private', to_label: 'Corporal', reason: REASON, created_at: '2026-11-28T10:00:00.000Z' },
            { ...base, id: 'u66', kind: 'unit', from_label: 'Rescue 1', to_label: 'Rescue 2', reason: 'not a rank line', created_at: '2026-11-28T09:00:00.000Z' },
            { ...base, id: 'o66', kind: 'rank', from_label: 'Corporal', to_label: 'Sergeant', reason: null, created_at: '2026-11-28T08:00:00.000Z' },
        );
    });

    // Which grant unlocks the words is pinned by one reader holding only it, and one holding only the rank grant (Manage's own,
    // admin:user:update) who reads none.
    const conductOnly = () => fullUserRow(92, { role_id: 10, __perms: ['user:view:roster', 'user:manage:conduct_record'] });
    const rankOfficerOnly = () => fullUserRow(91, { role_id: 9, __perms: ['user:view:roster', 'admin:user:update'] });

    it.each([['the member', VIEWERS.self], ['a personnel officer', VIEWERS.hr], ['a conduct reader and nothing else', conductOnly]])('%s reads the reason on the rank line', async (_l, viewer) => {
        const rec = await read(viewer());
        expect(line(rec, 'r66')).toMatchObject({ kind: 'rank', fromLabel: 'Private', toLabel: 'Corporal', reason: REASON });
    });

    it('a line of another kind, and a rank line with none, carry no reason', async () => {
        const rec = await read(VIEWERS.self());
        expect(line(rec, 'u66')).toBeDefined();
        expect(line(rec, 'u66')).not.toHaveProperty('reason');
        expect(line(rec, 'o66')).toBeDefined();
        expect(line(rec, 'o66')).not.toHaveProperty('reason');
    });

    // Every officer's move carries words and a carried-out demotion carries none, so to a reader who may not know of a sanction the
    // reason is never sent, on any line. Mutant: pass withholdReason false in getPersonnelRecord and this goes red.
    it.each([['a peer', VIEWERS.peer], ['a dispatcher', VIEWERS.dispatcher], ['a roster reader', VIEWERS.rosterOnly], ['a rank officer who keeps no conduct records', rankOfficerOnly]])('%s reads the rank line with no reason', async (_l, viewer) => {
        const rec = await read(viewer());
        expect(line(rec, 'r66')).toMatchObject({ kind: 'rank', fromLabel: 'Private', toLabel: 'Corporal' });
        expect(line(rec, 'r66')).not.toHaveProperty('reason');
        expect(rec.events.state === 'ok' && rec.events.data.some((e) => 'reason' in e)).toBe(false);
    });
});

describe("A carried-out demotion is not told apart by a missing reason", () => {
    beforeEach(() => {
        h.db = makeRecordDb();
        seedRecordOrg(h.db.state, USER_SELECT_QUERY);
        h.db.state.tables.ranks = [
            { id: 3, organization_id: ORG, name: 'Petty Officer', icon_url: null, sort_order: 3 },
            { id: 4, organization_id: ORG, name: 'Chief Petty Officer', icon_url: null, sort_order: 4 },
            { id: 5, organization_id: ORG, name: 'Warrant Officer', icon_url: null, sort_order: 5 },
        ];
        Object.assign((h.db.state.tables.users as Array<Record<string, unknown>>).find((r) => r.id === SUBJECT)!, { rank_id: 3 });
    });

    const rankLines = async (viewerRow: Record<string, unknown>) => {
        const rec = await getPersonnelRecord(ORG, SUBJECT, viewerOf(viewerRow), { clientRoleId: CLIENT_ROLE });
        const wire = JSON.parse(JSON.stringify(rec)) as PersonnelRecord;
        return (wire.events.state === 'ok' ? wire.events.data : []).filter((e) => e.kind === 'rank' && e.fromLabel && e.toLabel && e.by);
    };

    it("an officer's promotion (words) then carryOut's exact call (none): a peer sees no words on either, the conduct reader sees the officer's", async () => {
        await updateUser(SUBJECT, { rankId: 5, rankReason: 'Led the convoy.' }, ORG, { id: HR });
        await updateUser(SUBJECT, { rankId: 4 }, ORG, { id: HR }, { carriedOut: true });

        const peer = (await rankLines(VIEWERS.peer())).filter((e) => e.toLabel === 'Warrant Officer' || e.toLabel === 'Chief Petty Officer');
        expect(peer).toHaveLength(2);
        expect(peer.filter((e) => 'reason' in e)).toEqual([]);

        const hr = (await rankLines(VIEWERS.hr())).filter((e) => e.toLabel === 'Warrant Officer' || e.toLabel === 'Chief Petty Officer');
        expect(hr.map((e) => [e.toLabel, e.reason]).sort()).toEqual([['Chief Petty Officer', undefined], ['Warrant Officer', 'Led the convoy.']]);
    });
});
