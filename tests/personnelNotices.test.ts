import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The record's history lines and the five notices
// =============================================================================
// lib/db/personnelChanges.ts runs for REAL over a constraint-true row store
// (tests/fixtures/personnelStore.ts: column lists, 012's CHECKs, FKs, the 1,000-row cap), and so do
// the spine it calls — notify(), its audience resolver, common.ts's broadcastToOrg and getSystemRoles.
// Only the web-push leg (lib/pushTransport.ts, the one leaf that leaves the process) is stubbed, and
// nothing else (the hire opens a holding through lib/db/positionHoldings.ts, for real).
//
// What is pinned, each by what lands in the tables and on the channel:
//   - one history row per change, with its snapshot labels and its actor, and nothing for no change
//     or a malformed change; a label is clamped so 012's CHECK never drops the row;
//   - the member's notice: fyi · about_me · source personnel · sourceId = the history row · a link to
//     their record · GENERIC words (no label, no name) — and NONE for a self-edit, a subject who is
//     now a Client (the Client ROLE ID) or has left, or a subject outside the org;
//   - a unit move tells the old and new unit's DIRECT lead (org_business), minus the member and the
//     actor, read in-org (a leader id from another org, or a Client lead, is told nothing);
//   - bulk: ONE insert, ONE notify for the members and ONE for the leads = exactly two
//     notification_update emits, however many moved;
//   - commendations: an award's notice has source NULL, the actor never told about their own award;
//     a WITHDRAWAL is a history line told like any change.
//   - the transport: only an award landing reaches deliverPush; every other personnel notice
//     is bell only.
//   - the writers: the transfer's post (no push of its own, tests/transferPostAlreadyMoved.test.ts holds its claim), the HR
//     hire, the single and bulk award and the withdrawal all land here;
//   - never throws: a failed history insert tells nobody; a failed read resolves.

import type { Row, Store } from './fixtures/personnelStore';

const h = vi.hoisted(() => ({ store: null as unknown as Store, notifyCalls: [] as Array<{ to: unknown }> }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeStore } = await import('./fixtures/personnelStore');
    h.store = makeStore();
    return {
        supabase: h.store.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/pushTransport.js', () => ({
    deliverPush: vi.fn(async () => undefined),
    loadRecipientProfiles: vi.fn(async (ids: number[]) => new Map(ids.map((id) => [id, { userId: id, timezone: null, dateFormat: null }]))),
}));
// The REAL notify(), wrapped so a test can see whether it was even ASKED (the spine drops a departed
// recipient on its own; the writer must not lean on that).
vi.mock('../lib/db/notifications.js', async (importOriginal) => {
    const real = await importOriginal<typeof import('../lib/db/notifications.js')>();
    return {
        ...real,
        notify: vi.fn(async (input: Parameters<typeof real.notify>[0]) => { h.notifyCalls.push({ to: input.to }); return real.notify(input); }),
    };
});

import { systemRoles } from './fixtures/personnelStore';
import { cache } from '../lib/cache';
import { deliverPush } from '../lib/pushTransport.js';
import {
    recordChange, recordChanges, tellCommended, clampRecordLabel, planRecordEvent,
    MEMBER_NOTICE_WORDS, LEAD_JOINED_WORDS, LEAD_LEFT_WORDS, COMMENDED_WORDS,
    OWN_RECORD_LINK, PERSONNEL_DIRECTORY_LINK, recordLinkFor, MEMBER_NOTICE_WORDS_MIXED, PROFILE_CLEARED_WORDS, LEAD_BULK_BODY,
    PERSONNEL_CHANGE_TYPE,
} from '../lib/db/personnelChanges';
import { processJobApproval, updateApplicationStatus } from '../lib/db/hr';
import { ApplicationStatus } from '../types';
import { awardCommendation, bulkAwardCommendation, revokeCommendation } from '../lib/db/system';
import { RECORD_EVENT_LABEL_MAX } from '../lib/memberProfile';
import type { PersonnelChange } from '../types';

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

// Roles: Client 1 · Member 2 · Dispatcher 3 · Admin 4 (ORG); 11–14 (OTHER).
const member = (id: number, unitId: number | null, extra: Row = {}): Row => ({ id, organization_id: ORG, role_id: 2, deleted_at: null, unit_id: unitId, name: `Member ${id}`, rsi_handle: `m${id}`, ...extra });

const OFFICER = 20;
const LEAD_A = 30; // leads unit 100
const LEAD_B = 31; // leads unit 200
const CLIENT = 40;
const DEPARTED = 50;
const FOREIGN = 90;

function seed(): Record<string, Row[]> {
    return {
        roles: [...systemRoles(ORG, 1), ...systemRoles(OTHER, 11)],
        users: [
            member(10, 100), member(11, 100), member(12, 300), member(13, null),
            member(OFFICER, null, { role_id: 4, name: 'Tess Aldren' }),
            member(LEAD_A, 100, { name: 'Lead Alpha' }), member(LEAD_B, 200, { name: 'Lead Bravo' }),
            member(CLIENT, null, { role_id: 1 }),
            member(DEPARTED, 100, { deleted_at: '2026-09-01T00:00:00.000Z' }),
            { id: FOREIGN, organization_id: OTHER, role_id: 12, deleted_at: null, unit_id: 900, name: 'Elsewhere' },
        ],
        units: [
            { id: 100, organization_id: ORG, name: 'Logistics 2', leader_id: LEAD_A, is_restricted: false },
            { id: 200, organization_id: ORG, name: 'Rescue 3', leader_id: LEAD_B, is_restricted: true },
            // A leader id that belongs to ANOTHER org (legacy data): never told.
            { id: 300, organization_id: ORG, name: 'Recon', leader_id: FOREIGN, is_restricted: false },
            // A Client leading a unit: never told.
            { id: 400, organization_id: ORG, name: 'Liaison', leader_id: CLIENT, is_restricted: false },
            { id: 900, organization_id: OTHER, name: 'Their unit', leader_id: FOREIGN, is_restricted: false },
        ],
        member_record_events: [],
        notifications: [],
        commendations: [{ id: 7, organization_id: ORG, name: 'Rescue Star' }, { id: 8, organization_id: OTHER, name: 'Their Star' }],
        user_commendations: [],
        hr_transfer_requests: [],
        hr_applications: [],
        hr_job_applications: [],
        hr_job_postings: [],
        personnel_positions: [{ id: 5, organization_id: ORG, name: 'Medic' }, { id: 6, organization_id: ORG, name: 'Flight Lead' }],
        user_hr_position_history: [],
    };
}

beforeEach(() => {
    h.store.reset(seed());
    h.notifyCalls = [];
    cache.clear();
    vi.mocked(deliverPush).mockClear();
});

const events = () => h.store.rows.member_record_events;
const notes = () => h.store.rows.notifications;
const emits = () => h.store.broadcasts.filter((b) => b.event === 'notification_update');
const notesFor = (userId: number) => notes().filter((n) => n.user_id === userId);

const rank = (over: Partial<PersonnelChange> = {}): PersonnelChange => ({
    organizationId: ORG, userId: 10, kind: 'rank', fromLabel: 'Ensign', toLabel: 'Lieutenant',
    actorUserId: OFFICER, source: 'admin', ...over,
});
const move = (userId: number, fromUnitId: number | null, toUnitId: number | null, over: Partial<PersonnelChange> = {}): PersonnelChange => ({
    organizationId: ORG, userId, kind: 'unit', fromLabel: fromUnitId === null ? null : `Unit ${fromUnitId}`, toLabel: toUnitId === null ? null : `Unit ${toUnitId}`,
    actorUserId: OFFICER, source: 'admin', unitMove: { fromUnitId, toUnitId }, ...over,
});

/** Every word a generic notice must never carry. */
const LEAKS = ['Ensign', 'Lieutenant', 'Tess', 'Aldren', 'Logistics', 'Rescue', 'Unit ', 'Member 10', 'Medic', 'Flight Lead', 'Star', 'Alpha', 'Yela'];
const expectGeneric = (rows: Row[]) => {
    for (const n of rows) for (const w of LEAKS) {
        expect(String(n.title), `title leaks ${w}`).not.toContain(w);
        expect(String(n.body ?? ''), `body leaks ${w}`).not.toContain(w);
    }
};

describe('one change: its history line and the member\'s notice', () => {
    it('a rank change writes one line (labels, actor, source) and tells the member once, generically, linked to the line', async () => {
        await recordChange(rank());
        expect(events()).toHaveLength(1);
        const line = events()[0];
        expect(line).toMatchObject({ organization_id: ORG, user_id: 10, kind: 'rank', seat: null, field: null, from_label: 'Ensign', to_label: 'Lieutenant', actor_user_id: OFFICER, actor_system: null, source: 'admin' });

        expect(notes()).toHaveLength(1);
        expect(notes()[0]).toMatchObject({
            user_id: 10, organization_id: ORG, kind: 'fyi', category: 'about_me', source: 'personnel', source_id: line.id,
            title: MEMBER_NOTICE_WORDS.rank.title, body: MEMBER_NOTICE_WORDS.rank.body, link: `?view=member-record&member=10`,
        });
        expectGeneric(notes());
        expect(emits()).toHaveLength(1);
        expect(emits()[0].payload).toEqual({ targetUserIds: [10] });
    });

    it('no change writes nothing and tells nobody (the same label; a unit move to the same unit id)', async () => {
        await recordChange(rank({ fromLabel: 'Ensign', toLabel: 'Ensign' }));
        await recordChange(move(10, 100, 100, { fromLabel: 'A', toLabel: 'B' }));
        expect(events()).toHaveLength(0);
        expect(notes()).toHaveLength(0);
        expect(emits()).toHaveLength(0);
    });

    it('two units sharing a name are still a move (judged on ids, not labels)', async () => {
        await recordChange(move(10, 100, 200, { fromLabel: 'Same', toLabel: 'Same' }));
        expect(events()).toHaveLength(1);
    });

    it('a self-edit is on the record but not told to its own author', async () => {
        await recordChange(rank({ userId: OFFICER, actorUserId: OFFICER }));
        expect(events()).toHaveLength(1);
        expect(notes()).toHaveLength(0);
        expect(emits()).toHaveLength(0);
    });

    it('a subject who is now a Client (a same-save demotion, by the Client ROLE ID) is not told', async () => {
        await recordChange(rank({ userId: CLIENT }));
        expect(events()).toHaveLength(1);
        expect(notes()).toHaveLength(0);
    });

    it('a subject who has left is not told — the spine is not even asked', async () => {
        await recordChange(rank({ userId: DEPARTED }));
        expect(events()).toHaveLength(1);
        expect(notes()).toHaveLength(0);
        expect(h.notifyCalls).toEqual([]);
    });

    it('a subject outside the org gets no line and no notice (a row is never written about another tenant\'s member)', async () => {
        await recordChange(rank({ userId: FOREIGN }));
        expect(events()).toHaveLength(0);
        expect(notes()).toHaveLength(0);
    });

    it('a change whose org differs across a batch writes nothing at all', async () => {
        await recordChanges([rank(), rank({ organizationId: OTHER, userId: FOREIGN })]);
        expect(events()).toHaveLength(0);
    });

    it('the Discord role sync is a system actor: the line names it, and the member is told', async () => {
        await recordChange(rank({ actorUserId: null, actorSystem: 'discord_roles', source: 'discord_sync' }));
        expect(events()[0]).toMatchObject({ actor_user_id: null, actor_system: 'discord_roles', source: 'discord_sync' });
        expect(notesFor(10)).toHaveLength(1);
    });

    it('a record-field change carries the field and no words, and reads the record-field words', async () => {
        await recordChange({ organizationId: ORG, userId: 10, kind: 'profile', field: 'job_title', fromLabel: null, toLabel: null, actorUserId: OFFICER, source: 'admin' });
        expect(events()[0]).toMatchObject({ kind: 'profile', field: 'job_title', from_label: null, to_label: null });
        expect(notes()[0]).toMatchObject({ title: MEMBER_NOTICE_WORDS.profile.title, body: MEMBER_NOTICE_WORDS.profile.body });
    });

    it('a position change carries its seat', async () => {
        await recordChange({ organizationId: ORG, userId: 10, kind: 'position', seat: 'secondary', fromLabel: null, toLabel: 'Medic', actorUserId: OFFICER, source: 'admin' });
        expect(events()[0]).toMatchObject({ kind: 'position', seat: 'secondary', to_label: 'Medic' });
        expect(notes()[0]).toMatchObject({ title: MEMBER_NOTICE_WORDS.position.title });
    });

    it.each([
        ['a profile change without its field', { kind: 'profile' as const, fromLabel: null, toLabel: null }],
        ['a field on a rank change', { field: 'intro' as const }],
        ['a seat on a rank change', { seat: 'primary' as const }],
        ['no actor at all', { actorUserId: null }],
        ['an unknown source', { source: 'nightly' as unknown as PersonnelChange['source'] }],
        ['an unknown system actor', { actorSystem: 'cron' as unknown as PersonnelChange['actorSystem'] }],
        ['a non-integer subject', { userId: 1.5 }],
    ])('%s is dropped before the insert (012 would refuse it)', async (_label, over) => {
        await recordChange(rank(over as Partial<PersonnelChange>));
        expect(events()).toHaveLength(0);
        expect(notes()).toHaveLength(0);
        expect(h.store.calls.some((c) => c.table === 'member_record_events')).toBe(false);
    });

    it('an over-long label is clamped to the CHECK\'s length in code points (never a dropped row), a surrogate pair kept whole', async () => {
        const long = '🚀'.repeat(200);
        await recordChange(rank({ toLabel: long }));
        expect(events()).toHaveLength(1);
        expect(Array.from(String(events()[0].to_label))).toHaveLength(RECORD_EVENT_LABEL_MAX);
        expect(clampRecordLabel(`  ${'x'.repeat(130)}  `)).toHaveLength(RECORD_EVENT_LABEL_MAX);
        expect(clampRecordLabel('   ')).toBeNull();
        expect(clampRecordLabel(`a${String.fromCharCode(0)}b`)).toBe('ab');
        expect(clampRecordLabel(`a${String.fromCharCode(0xd800)}b`)).toBe('ab');
    });

    it('a history insert that fails tells nobody, and never throws', async () => {
        h.store.fail((c) => (c.table === 'member_record_events' && c.verb === 'insert' ? { code: '57P01', message: 'terminating connection' } : null));
        await expect(recordChange(rank())).resolves.toBeUndefined();
        expect(notes()).toHaveLength(0);
        expect(emits()).toHaveLength(0);
    });

    it('a BULK history insert that fails tells nobody either (the bulk notice needs no line id to be sent)', async () => {
        h.store.fail((c) => (c.table === 'member_record_events' && c.verb === 'insert' ? { code: '57P01', message: 'terminating connection' } : null));
        await expect(recordChanges([rank({ userId: 10 }), rank({ userId: 11 }), move(12, 300, 100)])).resolves.toBeUndefined();
        expect(h.notifyCalls).toEqual([]);
        expect(notes()).toHaveLength(0);
        expect(emits()).toHaveLength(0);
    });

    it('a subject read that fails writes nothing and never throws', async () => {
        h.store.fail((c) => (c.table === 'users' ? { code: '57P01', message: 'down' } : null));
        await expect(recordChange(rank())).resolves.toBeUndefined();
        expect(events()).toHaveLength(0);
    });

    it('a missing org writes nothing and never throws', async () => {
        await expect(recordChange(rank({ organizationId: '' }))).resolves.toBeUndefined();
        expect(h.store.calls).toHaveLength(0);
    });

    it('the Client role unknown ⇒ the line is written and nobody is told (fail closed)', async () => {
        h.store.rows.roles = [];
        await recordChange(rank());
        expect(events()).toHaveLength(1);
        expect(notes()).toHaveLength(0);
    });

    it('planRecordEvent never lets a label reach the CHECK over its length', () => {
        const p = planRecordEvent(rank({ fromLabel: 'y'.repeat(500) }));
        expect(p.ok).toBe(true);
        if (p.ok) expect(String(p.row.from_label).length).toBe(RECORD_EVENT_LABEL_MAX);
    });
});

describe('a unit move tells the member and both units\' direct leads', () => {
    it('member 10 moves 100 → 200: the member, the old lead ("left") and the new lead ("joined"), two emits', async () => {
        await recordChange(move(10, 100, 200));
        const line = events()[0];
        expect(line).toMatchObject({ kind: 'unit', from_label: 'Unit 100', to_label: 'Unit 200' });

        expect(notesFor(10)).toEqual([expect.objectContaining({ category: 'about_me', title: MEMBER_NOTICE_WORDS.unit.title })]);
        expect(notesFor(LEAD_A)).toEqual([expect.objectContaining({
            category: 'org_business', kind: 'fyi', source: 'personnel', source_id: line.id,
            title: LEAD_LEFT_WORDS.title, body: LEAD_LEFT_WORDS.body, link: recordLinkFor(10),
        })]);
        expect(notesFor(LEAD_B)).toEqual([expect.objectContaining({ category: 'org_business', title: LEAD_JOINED_WORDS.title, link: recordLinkFor(10) })]);
        expect(notes()).toHaveLength(3);
        // The lead of a RESTRICTED unit (200) and the other lead read no unit name at all.
        expectGeneric(notes());
        expect(emits()).toHaveLength(2);
    });

    it('the actor is never told as a lead', async () => {
        await recordChange(move(10, 100, 200, { actorUserId: LEAD_A }));
        expect(notesFor(LEAD_A)).toHaveLength(0);
        expect(notesFor(LEAD_B)).toHaveLength(1);
    });

    it('the member is never told as their own lead (only as the member)', async () => {
        await recordChange(move(LEAD_A, 100, 200));
        expect(notesFor(LEAD_A)).toEqual([expect.objectContaining({ category: 'about_me' })]);
        expect(notesFor(LEAD_B)).toHaveLength(1);
    });

    it('leads are read in-org: a foreign leader id and a Client lead are told nothing', async () => {
        await recordChange(move(12, 300, 400));
        expect(notesFor(FOREIGN)).toHaveLength(0);
        expect(notesFor(CLIENT)).toHaveLength(0);
        expect(notes().map((n) => n.user_id)).toEqual([12]);
        // The units read carried the org (the tenant boundary under the service key).
        const unitsRead = h.store.calls.find((c) => c.table === 'units');
        expect(unitsRead?.preds).toEqual(expect.arrayContaining([{ op: 'eq', col: 'organization_id', val: ORG }]));
    });

    it('a unit id from another org resolves no lead', async () => {
        await recordChange(move(10, 100, 900));
        expect(notesFor(FOREIGN)).toHaveLength(0);
        expect(notesFor(LEAD_A)).toHaveLength(1);
    });

    it('joining from no unit tells only the new lead; leaving to none only the old one', async () => {
        await recordChange(move(13, null, 200));
        expect(notesFor(LEAD_B)).toHaveLength(1);
        expect(notesFor(LEAD_A)).toHaveLength(0);
        h.store.reset(seed());
        await recordChange(move(10, 100, null));
        expect(notesFor(LEAD_A)).toHaveLength(1);
        expect(notesFor(LEAD_B)).toHaveLength(0);
    });
});

describe('bulk: one insert, one notice call for the members, one for the leads', () => {
    it('three rank changes ⇒ one insert of three lines, one notify, ONE emit', async () => {
        await recordChanges([rank({ userId: 10 }), rank({ userId: 11 }), rank({ userId: 12 })]);
        expect(h.store.calls.filter((c) => c.table === 'member_record_events' && c.verb === 'insert')).toHaveLength(1);
        expect(events()).toHaveLength(3);
        expect(notes().map((n) => n.user_id).sort()).toEqual([10, 11, 12]);
        // A bulk notice has no single subject: source kept for grouping, no sourceId, the own-record link.
        for (const n of notes()) expect(n).toMatchObject({ source: 'personnel', source_id: null, link: OWN_RECORD_LINK, title: MEMBER_NOTICE_WORDS.rank.title });
        expect(emits()).toHaveLength(1);
    });

    it('a bulk unit move ⇒ exactly TWO emits (members, leads), counts in the lead titles, no names', async () => {
        await recordChanges([move(10, 100, 200), move(11, 100, 200), move(13, null, 200)]);
        expect(emits()).toHaveLength(2);
        expect(notesFor(LEAD_B)).toEqual([expect.objectContaining({ title: '3 members joined your unit', link: PERSONNEL_DIRECTORY_LINK, source_id: null })]);
        expect(notesFor(LEAD_A)).toEqual([expect.objectContaining({ title: '2 members left your unit', link: PERSONNEL_DIRECTORY_LINK })]);
        expect(notes().filter((n) => n.category === 'about_me')).toHaveLength(3);
        expectGeneric(notes());
    });

    it('in a bulk call the self-edited, Client and outside-org subjects are dropped from the one notice', async () => {
        await recordChanges([rank({ userId: 10 }), rank({ userId: OFFICER }), rank({ userId: CLIENT }), rank({ userId: FOREIGN })]);
        expect(events().map((e) => e.user_id).sort((a, b) => Number(a) - Number(b))).toEqual([10, OFFICER, CLIENT]);
        expect(notes().map((n) => n.user_id)).toEqual([10]);
        expect(emits()).toHaveLength(1);
    });
});

describe('commendations: source null, the author never told', () => {
    it('tellCommended — one row, source and sourceId null, the member\'s record link', async () => {
        await tellCommended(ORG, { userIds: [10], actorUserId: OFFICER });
        expect(notes()).toEqual([expect.objectContaining({ user_id: 10, category: 'about_me', source: null, source_id: null, title: COMMENDED_WORDS.title, link: recordLinkFor(10) })]);
    });

    it('many at once: one call, one emit; the actor, a Client and a foreign id are dropped', async () => {
        await tellCommended(ORG, { userIds: [10, 11, OFFICER, CLIENT, FOREIGN], actorUserId: OFFICER });
        expect(notes().map((n) => n.user_id).sort()).toEqual([10, 11]);
        for (const n of notes()) expect(n).toMatchObject({ source: null, link: OWN_RECORD_LINK });
        expect(emits()).toHaveLength(1);
    });

});

describe('the writers', () => {
    it('a transfer posted (the line lib/db/transfers.ts postTransfer sends, pinned in tests/transferLeadStages.test.ts): on the record with the officer as actor; member + both leads told; nothing pushed', async () => {
        await recordChanges([{
            organizationId: ORG, userId: 10, actorUserId: OFFICER, source: 'hr_transfer', kind: 'unit', fromLabel: 'Logistics 2', toLabel: 'Rescue 3',
            unitMove: { fromUnitId: 100, toUnitId: 200 },
        }]);
        expect(events()).toEqual([expect.objectContaining({ kind: 'unit', from_label: 'Logistics 2', to_label: 'Rescue 3', actor_user_id: OFFICER, source: 'hr_transfer' })]);
        expect(notes().map((n) => n.user_id).sort()).toEqual([10, LEAD_A, LEAD_B]);
        expect(emits()).toHaveLength(2);
        expect(deliverPush).not.toHaveBeenCalled();
    });

    it('HR hire: the position is taken up on the record (snapshotted) with the officer as actor; the member told', async () => {
        h.store.rows.hr_applications.push({ id: 'app-1', organization_id: ORG, linked_user_id: 10, kind: 'application', outcome: null, status: 'Interviewing', referral_source: 'INTERNAL_JOB', vacancy_id: 'job-1' });
        h.store.rows.hr_job_applications.push({ id: 'ja-1', job_id: 'job-1', applicant_id: 10, created_at: '2026-09-20T00:00:00Z' });
        h.store.rows.hr_job_postings.push({ id: 'job-1', organization_id: ORG, position_id: 6, title: 'Pilot' });
        // Member 10 already holds Medic; the hire adds Flight Lead beside it and writes no users slot.
        h.store.rows.user_hr_position_history.push({ id: 1, organization_id: ORG, user_id: 10, position_id: 5, position_label: 'Medic', started_at: '2026-01-01T00:00:00Z', ended_at: null, end_reason: null });
        await updateApplicationStatus('app-1', ApplicationStatus.Hired, 'Hired.', OFFICER, ORG);
        expect(events()).toEqual([expect.objectContaining({ kind: 'position', from_label: null, to_label: 'Flight Lead', actor_user_id: OFFICER, source: 'hr_hire' })]);
        expect(h.store.rows.user_hr_position_history.filter((r) => !r.ended_at).map((r) => [r.position_id, r.position_label])).toEqual([[5, 'Medic'], [6, 'Flight Lead']]);
        expect(h.store.rows.user_hr_position_history.find((r) => r.position_id === 6)).toMatchObject({ assigned_by: OFFICER, reason: 'Hired.' });
        expect(h.store.calls.filter((c) => c.table === 'users' && c.verb !== 'select')).toEqual([]);
        expect(notesFor(10)).toEqual([expect.objectContaining({ title: MEMBER_NOTICE_WORDS.position.title })]);
    });

    it('a single award tells the member (source null); nobody awards themselves, and nobody is told of it', async () => {
        await awardCommendation(10, 7, 'For pulling three crews out of Yela.', OFFICER, ORG);
        expect(notesFor(10)).toEqual([expect.objectContaining({ source: null, title: COMMENDED_WORDS.title })]);
        await expect(awardCommendation(OFFICER, 7, 'Self.', OFFICER, ORG)).rejects.toThrow("You can't award yourself");
        expect(notesFor(OFFICER)).toHaveLength(0);
    });

    it('a bulk award notifies ONCE per call', async () => {
        await bulkAwardCommendation([10, 11, 12], 7, 'For the Yela evacuation.', OFFICER, ORG);
        expect(notes().map((n) => n.user_id).sort()).toEqual([10, 11, 12]);
        expect(emits()).toHaveLength(1);
    });

    it('a RACE: another withdrawal deletes the award between our read and our delete — no line, nobody told twice, and no success', async () => {
        h.store.rows.user_commendations.push({ id: 502, user_id: 10, commendation_id: 7, reason: 'x', awarded_by: OFFICER });
        h.store.fail((c) => {
            if (c.table === 'user_commendations' && c.verb === 'delete') h.store.rows.user_commendations = [];
            return null;
        });
        // Security stage 1: the delete that matched nothing is the one 404 (lib/db/recordGone.ts), never a success.
        await expect(revokeCommendation(502, ORG, LEAD_A)).rejects.toThrow('That is no longer available.');
        expect(notesFor(10)).toHaveLength(0);
        expect(events()).toHaveLength(0);
    });
});

// =============================================================================
// =============================================================================
// The award row is still deleted. The history gains "<award> withdrawn by <officer>": kind
// 'commendation', the award's NAME as from_label (read in-org, before the delete), to_label null,
// the withdrawer as the actor. Never the citation, never who gave it. The member is told through
// recordChange like any change (source personnel, the line's id), bell only.
describe('a withdrawn commendation leaves a line', () => {
    const CITATION = 'For pulling three crews out of Yela.';
    const award = (id: number, userId: number, commendationId: number, awardedBy = OFFICER) =>
        h.store.rows.user_commendations.push({ id, user_id: userId, commendation_id: commendationId, reason: CITATION, awarded_by: awardedBy });

    it('One line with the award\'s name and the withdrawer; no citation, no awarder; one generic notice on the line; a second withdrawal adds nothing', async () => {
        award(501, 10, 7);
        // The act names the award alone, so the answer names the member whose own row the console re-reads.
        expect(await revokeCommendation(501, ORG, LEAD_A)).toEqual({ userId: 10 });
        expect(h.store.rows.user_commendations).toHaveLength(0);
        expect(events()).toEqual([expect.objectContaining({
            organization_id: ORG, user_id: 10, kind: 'commendation', from_label: 'Rescue Star', to_label: null, seat: null, field: null,
            actor_user_id: LEAD_A, actor_system: null, source: 'admin',
        })]);
        // Neither the citation nor who gave the award is kept anywhere on the line.
        const lineJson = JSON.stringify(events());
        expect(lineJson).not.toContain('Yela');
        expect(lineJson).not.toContain('awarded_by');
        expect(lineJson).not.toContain('reason');
        expect(Object.values(events()[0])).not.toContain(OFFICER);

        expect(notesFor(10)).toEqual([expect.objectContaining({
            kind: 'fyi', category: 'about_me', type: PERSONNEL_CHANGE_TYPE, source: 'personnel', source_id: events()[0].id,
            title: MEMBER_NOTICE_WORDS.commendation.title, body: MEMBER_NOTICE_WORDS.commendation.body, link: recordLinkFor(10),
        })]);
        expect(notes()).toHaveLength(1);
        expectGeneric(notes());
        expect(JSON.stringify(notes())).not.toContain('withdrawnBy');

        // The second finds nothing: the one 404, no second line.
        await expect(revokeCommendation(501, ORG, LEAD_A)).rejects.toThrow('That is no longer available.');
        expect(events()).toHaveLength(1);
        expect(notes()).toHaveLength(1);
    });

    it('The name read fails — the award is still withdrawn and the line is still written, with no name', async () => {
        award(504, 10, 7);
        h.store.fail((c) => (c.table === 'commendations' && c.verb === 'select' ? { code: '57P01', message: 'down' } : null));
        await revokeCommendation(504, ORG, LEAD_A);
        expect(h.store.rows.user_commendations).toHaveLength(0);
        expect(events()).toEqual([expect.objectContaining({ kind: 'commendation', from_label: null, to_label: null, actor_user_id: LEAD_A })]);
        expect(notesFor(10)).toHaveLength(1);
    });

    it('The name is read in-org — a legacy award pointing at another org\'s catalogue lends no name', async () => {
        award(505, 10, 8);
        await revokeCommendation(505, ORG, LEAD_A);
        expect(events()).toEqual([expect.objectContaining({ kind: 'commendation', from_label: null })]);
        expect(JSON.stringify([...events(), ...notes()])).not.toContain('Their Star');
        const nameRead = h.store.calls.find((c) => c.table === 'commendations' && c.verb === 'select');
        expect(nameRead?.preds).toEqual(expect.arrayContaining([{ op: 'eq', col: 'organization_id', val: ORG }]));
    });

    it('A self-withdrawal is on the record and tells nobody', async () => {
        award(506, OFFICER, 7);
        await revokeCommendation(506, ORG, OFFICER);
        expect(events()).toEqual([expect.objectContaining({ user_id: OFFICER, kind: 'commendation', actor_user_id: OFFICER })]);
        expect(notes()).toHaveLength(0);
    });

    it('The member\'s user_update is sent only after the line exists (an open record re-reads on it)', async () => {
        award(507, 10, 7);
        // How many lines existed at the moment each user_update for member 10 went out.
        const seen: number[] = [];
        const sent = h.store.broadcasts;
        const original = Array.prototype.push;
        Object.defineProperty(sent, 'push', {
            configurable: true,
            value(this: typeof sent, ...items: typeof sent) {
                for (const b of items) if (b.event === 'user_update' && b.payload.userId === 10) seen.push(events().length);
                return original.apply(this, items);
            },
        });
        try {
            await revokeCommendation(507, ORG, LEAD_A);
        } finally {
            delete (sent as unknown as Record<string, unknown>).push;
        }
        expect(seen).toEqual([1]);
    });

    it('planRecordEvent: a commendation line with no labels is written; one with a to_label, a seat or a field is malformed', () => {
        const withdrawn = (over: Partial<PersonnelChange> = {}): PersonnelChange => ({
            organizationId: ORG, userId: 10, kind: 'commendation', fromLabel: null, toLabel: null, actorUserId: LEAD_A, source: 'admin', ...over,
        });
        expect(planRecordEvent(withdrawn())).toMatchObject({ ok: true, row: { kind: 'commendation', from_label: null, to_label: null } });
        expect(planRecordEvent(withdrawn({ fromLabel: 'Rescue Star' }))).toMatchObject({ ok: true, row: { from_label: 'Rescue Star' } });
        expect(planRecordEvent(withdrawn({ fromLabel: 'Rescue Star', toLabel: 'X' }))).toEqual({ ok: false, why: 'malformed', detail: 'to_label' });
        expect(planRecordEvent(withdrawn({ seat: 'primary' }))).toMatchObject({ ok: false, why: 'malformed', detail: 'seat' });
        expect(planRecordEvent(withdrawn({ field: 'intro' }))).toMatchObject({ ok: false, why: 'malformed', detail: 'field' });
    });
});

// =============================================================================
// Fold 3 (FX-push, canvas 14e) — only an award landing buzzes the phone
// =============================================================================
// Every personnel notice used to push, including each member of a bulk move or a Discord role sync.
// Now only tellCommended pushes; the rest pass notify's `push: false` (the bell only). The web-push
// leaf (deliverPush) is the mock; the rows still land in the bell.
describe('The bell for every personnel notice, the phone only for an award', () => {
    it('A rank change is in the bell and never pushed', async () => {
        await recordChange(rank());
        expect(notesFor(10)).toHaveLength(1);
        expect(deliverPush).not.toHaveBeenCalled();
    });

    it('A three-member bulk unit move (the members and both leads) is never pushed', async () => {
        await recordChanges([move(10, 100, 200), move(11, 100, 200), move(12, 300, 200)]);
        expect(notes().map((n) => n.user_id).sort((a, b) => Number(a) - Number(b))).toEqual([10, 11, 12, LEAD_A, LEAD_B]);
        expect(deliverPush).not.toHaveBeenCalled();
    });

    it('One member\'s move tells the member and both leads (the single forms), never pushed', async () => {
        await recordChange(move(10, 100, 200));
        expect(notes()).toHaveLength(3);
        expect(deliverPush).not.toHaveBeenCalled();
    });

    it('A Discord role sync of three is never pushed', async () => {
        const sync = (userId: number) => rank({ userId, actorUserId: null, actorSystem: 'discord_roles', source: 'discord_sync' });
        await recordChanges([sync(10), sync(11), sync(12)]);
        expect(notes()).toHaveLength(3);
        expect(deliverPush).not.toHaveBeenCalled();
    });

    it('A withdrawal and an officer\'s profile clear are never pushed', async () => {
        h.store.rows.user_commendations.push({ id: 510, user_id: 10, commendation_id: 7, reason: 'x', awarded_by: OFFICER });
        await revokeCommendation(510, ORG, LEAD_A);
        await recordChange({ organizationId: ORG, userId: 11, kind: 'profile', field: 'intro', fromLabel: null, toLabel: null, actorUserId: OFFICER, source: 'profile_clear' });
        expect(notesFor(10)).toHaveLength(1);
        expect(notesFor(11)).toHaveLength(1);
        expect(deliverPush).not.toHaveBeenCalled();
    });

    it('An award pushes once, to the member, in the award\'s words; a bulk award once, to all three', async () => {
        await awardCommendation(10, 7, 'For Yela.', OFFICER, ORG);
        expect(deliverPush).toHaveBeenCalledTimes(1);
        expect(vi.mocked(deliverPush).mock.calls[0][0]).toEqual([10]);
        expect(vi.mocked(deliverPush).mock.calls[0][1]).toMatchObject({ title: COMMENDED_WORDS.title, body: COMMENDED_WORDS.body });

        vi.mocked(deliverPush).mockClear();
        await bulkAwardCommendation([10, 11, 12], 7, 'For the Yela evacuation.', OFFICER, ORG);
        expect(deliverPush).toHaveBeenCalledTimes(1);
        expect([...vi.mocked(deliverPush).mock.calls[0][0]].sort((a, b) => a - b)).toEqual([10, 11, 12]);
        expect(vi.mocked(deliverPush).mock.calls[0][1]).toMatchObject({ title: COMMENDED_WORDS.title, body: COMMENDED_WORDS.body });
    });
});

// =============================================================================
// "No change" is judged on IDS when the writer has them (Lane A NEEDS 4)
// =============================================================================
// Rank and position lines used to be judged on their LABELS. Two ranks that share a name, or a failed
// in-org name read (both labels null), then read as "no change" and a real promotion was never on the
// record. The writers now hand over the ids they moved between (`fromId` / `toId`); labels decide only
// when a writer gives no id at all.
describe('A rank or seat change is judged on its ids', () => {
    it('two ranks that share a name are still a change (ids 3 → 5, both labels "Petty Officer")', async () => {
        await recordChange(rank({ fromLabel: 'Petty Officer', toLabel: 'Petty Officer', fromId: 3, toId: 5 }));
        expect(events()).toEqual([expect.objectContaining({ kind: 'rank', from_label: 'Petty Officer', to_label: 'Petty Officer' })]);
        expect(notesFor(10)).toHaveLength(1);
    });

    it('a failed name read (both labels null) is still a change when the ids differ — rank and seat alike', async () => {
        await recordChange(rank({ fromLabel: null, toLabel: null, fromId: 3, toId: 5 }));
        await recordChange({ organizationId: ORG, userId: 11, kind: 'position', seat: 'primary', fromLabel: null, toLabel: null, fromId: 5, toId: 6, actorUserId: OFFICER, source: 'admin' });
        expect(events().map((e) => [e.user_id, e.kind, e.from_label, e.to_label])).toEqual([[10, 'rank', null, null], [11, 'position', null, null]]);
    });

    it('a first rank (none → an id) is a change; the same id is none, whatever the labels say', async () => {
        await recordChange(rank({ fromLabel: null, toLabel: null, fromId: null, toId: 3 }));
        expect(events()).toHaveLength(1);
        await recordChange(rank({ userId: 11, fromLabel: 'Ensign', toLabel: 'Ensign (renamed)', fromId: 3, toId: 3 }));
        expect(events()).toHaveLength(1);
        expect(notesFor(11)).toHaveLength(0);
    });

    it('with no ids at all the labels still decide (a writer that has none)', async () => {
        await recordChange(rank({ fromLabel: 'Ensign', toLabel: 'Ensign' }));
        expect(events()).toHaveLength(0);
    });

    it('the HR hire hands its position id over: a second position sharing a held one\'s name is on the record; a held one is not', async () => {
        h.store.rows.personnel_positions.push({ id: 7, organization_id: ORG, name: 'Medic' });
        h.store.rows.hr_applications.push({ id: 'app-2', organization_id: ORG, linked_user_id: 10, kind: 'application', outcome: null, status: 'Interviewing', referral_source: 'INTERNAL_JOB', vacancy_id: 'job-2' });
        h.store.rows.hr_job_applications.push({ id: 'ja-2', job_id: 'job-2', applicant_id: 10, created_at: '2026-09-20T00:00:00Z' });
        h.store.rows.hr_job_postings.push({ id: 'job-2', organization_id: ORG, position_id: 7, title: 'Medic' });
        h.store.rows.user_hr_position_history.push({ id: 1, organization_id: ORG, user_id: 10, position_id: 5, position_label: 'Medic', started_at: '2026-01-01T00:00:00Z', ended_at: null, end_reason: null });
        await updateApplicationStatus('app-2', ApplicationStatus.Hired, 'Hired.', OFFICER, ORG);
        expect(events()).toEqual([expect.objectContaining({ kind: 'position', from_label: null, to_label: 'Medic', source: 'hr_hire' })]);
        expect(notesFor(10)).toHaveLength(1);
        // v15's second call (job approval) after the hire writes nothing: no second holding and no second line.
        await processJobApproval('app-2', ORG, OFFICER);
        expect(h.store.rows.user_hr_position_history.filter((r) => r.position_id === 7)).toHaveLength(1);
        expect(events()).toHaveLength(1);
    });
});

// =============================================================================
// One member's batch is told exactly as one change is (the single-subject save)
// =============================================================================
// updateUser hands ONE save to recordChanges in one call, however many fields it changed. A call with
// one change must read exactly like recordChange (the line's sourceId, the link to that member's
// record, the single lead words), and so must a save of one member that changed several things: only
// SEVERAL members make a call bulk (no sourceId, the own-record link, counts for the leads). Bulk stays
// one member notify + one lead notify.
describe('A single-subject batch reads as one change', () => {
    /** The notices a call wrote, without the ids and times that differ from run to run. */
    const shapeOf = () => {
        const byLine = new Map(events().map((e, i) => [e.id, `line${i}`]));
        return notes()
            .map((n) => ({ user_id: n.user_id, category: n.category, source: n.source, source_id: n.source_id === null ? null : byLine.get(n.source_id), title: n.title, body: n.body, link: n.link }))
            .sort((a, b) => Number(a.user_id) - Number(b.user_id));
    };

    it('recordChanges with ONE change is recordChange, notice for notice (a rank, then a unit move with its leads)', async () => {
        for (const change of [rank(), move(10, 100, 200)]) {
            h.store.reset(seed());
            cache.clear();
            await recordChange(change);
            const viaOne = shapeOf();
            const emitsOne = emits().length;
            h.store.reset(seed());
            cache.clear();
            await recordChanges([change]);
            expect(shapeOf()).toEqual(viaOne);
            expect(emits()).toHaveLength(emitsOne);
        }
        // And what the one-change form IS: the line's id, that member's record, the single lead words.
        expect(notesFor(10)).toEqual([expect.objectContaining({ source: 'personnel', source_id: events()[0].id, link: recordLinkFor(10) })]);
        expect(notesFor(LEAD_B)).toEqual([expect.objectContaining({ title: LEAD_JOINED_WORDS.title, body: LEAD_JOINED_WORDS.body, link: recordLinkFor(10), source_id: events()[0].id })]);
    });

    it('one save of one member that changed rank AND unit: the single form — sourceIds, the record link, the lead\'s own words; two emits', async () => {
        await recordChanges([rank(), move(10, 100, 200)]);
        expect(events()).toHaveLength(2);
        const unitLine = events().find((e) => e.kind === 'unit');
        const memberNote = notesFor(10);
        expect(memberNote).toHaveLength(1);
        expect(memberNote[0]).toMatchObject({
            source: 'personnel', link: recordLinkFor(10),
            // Two kinds in one save: the mixed words (still generic) — their own pair since the fold.
            title: MEMBER_NOTICE_WORDS_MIXED.title, body: MEMBER_NOTICE_WORDS_MIXED.body,
        });
        expect(events().map((e) => e.id)).toContain(memberNote[0].source_id);
        // The lead's notice is about the MOVE's line, in the single words, linking the member's record.
        expect(notesFor(LEAD_B)).toEqual([expect.objectContaining({ title: LEAD_JOINED_WORDS.title, body: LEAD_JOINED_WORDS.body, link: recordLinkFor(10), source_id: unitLine?.id })]);
        expect(notesFor(LEAD_A)).toEqual([expect.objectContaining({ title: LEAD_LEFT_WORDS.title, link: recordLinkFor(10), source_id: unitLine?.id })]);
        expect(emits()).toHaveLength(2);
        expectGeneric(notes());
    });

    it('two members in one call is still bulk: no sourceId, the own-record link, the lead\'s counts; two emits', async () => {
        await recordChanges([move(10, 100, 200), move(11, 100, 200)]);
        for (const n of notes().filter((x) => x.category === 'about_me')) expect(n).toMatchObject({ source_id: null, link: OWN_RECORD_LINK });
        expect(notesFor(LEAD_B)).toEqual([expect.objectContaining({ title: '2 members joined your unit', link: PERSONNEL_DIRECTORY_LINK, source_id: null })]);
        expect(emits()).toHaveLength(2);
    });
});

// =============================================================================
// No lead notice about a member who has no record to open
// =============================================================================
// tellMembers dropped a subject now on the Client role (a same-save demotion) or departed, but tellLeads
// checked only the LEADS: the old unit's lead read "A member left your unit / Open their record to see
// who." with a link to a record that 404s (a Client has no personnel file), and a bulk move that swept up
// a departed member counted them. The subject is judged the same way for the leads now.
describe('The leads are told only about a member with a record', () => {
    it('a same-save demotion to Client that also cleared the unit: the line is written, nobody is told', async () => {
        // The Manage tab's role picker sends roleId=client with unitId null; the subject reads as a Client after the write.
        await recordChange(move(CLIENT, 100, null));
        expect(events()).toHaveLength(1);
        expect(notesFor(LEAD_A)).toHaveLength(0);
        expect(notes()).toHaveLength(0);
        expect(emits()).toHaveLength(0);
    });

    it('a departed member\'s move tells no lead either', async () => {
        await recordChange(move(DEPARTED, 100, 200));
        expect(notesFor(LEAD_A)).toHaveLength(0);
        expect(notesFor(LEAD_B)).toHaveLength(0);
    });

    it('a bulk move that includes a departed member counts only the members with a record', async () => {
        await recordChanges([move(10, 100, 200), move(11, 100, 200), move(DEPARTED, 100, 200)]);
        expect(notesFor(LEAD_B)).toEqual([expect.objectContaining({ title: '2 members joined your unit', body: LEAD_BULK_BODY })]);
        expect(notesFor(LEAD_A)).toEqual([expect.objectContaining({ title: '2 members left your unit' })]);
        expect(emits()).toHaveLength(2);
    });

    it('a live member\'s move still tells both leads (the rule did not go wider)', async () => {
        await recordChange(move(11, 100, 200));
        expect(notesFor(LEAD_A)).toHaveLength(1);
        expect(notesFor(LEAD_B)).toHaveLength(1);
    });
});

// =============================================================================
// The profile notice says what happened
// =============================================================================
describe('A record field its own; a mixed save its own pair', () => {
    it('personnel:clear_profile_field (source profile_clear): "Your profile was edited" / "…what was removed and by whom."', async () => {
        await recordChange({ organizationId: ORG, userId: 10, kind: 'profile', field: 'intro', fromLabel: null, toLabel: null, actorUserId: OFFICER, source: 'profile_clear' });
        expect(notesFor(10)).toEqual([expect.objectContaining({ title: 'Your profile was edited', body: 'Your record shows what was removed and by whom.' })]);
        expect(PROFILE_CLEARED_WORDS).toEqual({ title: 'Your profile was edited', body: 'Your record shows what was removed and by whom.' });
        expectGeneric(notes());
    });

    it('a record field an officer SET (job title) is not a removal: it reads the record words, never "removed"', async () => {
        await recordChange({ organizationId: ORG, userId: 10, kind: 'profile', field: 'job_title', fromLabel: null, toLabel: null, actorUserId: OFFICER, source: 'admin' });
        expect(notesFor(10)).toEqual([expect.objectContaining({ title: 'Your record was updated', body: 'Your record shows the change and who made it.' })]);
        expect(String(notesFor(10)[0].body)).not.toMatch(/removed/);
    });

    it('the mixed pair is its own words, and none of them repeats "changed … changed"', () => {
        expect(MEMBER_NOTICE_WORDS_MIXED).toEqual({ title: 'Your record was updated', body: 'Your record shows the changes and who made them.' });
        for (const w of [...Object.values(MEMBER_NOTICE_WORDS), MEMBER_NOTICE_WORDS_MIXED, PROFILE_CLEARED_WORDS]) {
            expect(`${w.title} ${w.body}`.match(/\bchanged\b/g)?.length ?? 0, w.title).toBeLessThan(2);
        }
    });

    it('a bulk call with a clear for one member and a rank for another reads each member\'s own words', async () => {
        await recordChanges([
            { organizationId: ORG, userId: 10, kind: 'profile', field: 'callsign', fromLabel: null, toLabel: null, actorUserId: OFFICER, source: 'profile_clear' },
            rank({ userId: 11 }),
        ]);
        expect(notesFor(10)).toEqual([expect.objectContaining({ title: PROFILE_CLEARED_WORDS.title })]);
        expect(notesFor(11)).toEqual([expect.objectContaining({ title: MEMBER_NOTICE_WORDS.rank.title })]);
    });
});
