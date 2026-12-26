import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRecordDb } from './fixtures/personnelRecordDb';
import {
    ORG, SUBJECT, PEER, HR, CLIENT_ROLE, HR_ROLE, SECRET, VIEWERS, viewerOf, seedRecordOrg, fullUserRow,
} from './fixtures/personnelRecordSeed';
import type { PersonnelRecord } from '../types';

// =============================================================================
// The member record's sections — what each viewer receives (lib/db/memberRecord.ts)
// =============================================================================
// The REAL reader over a PostgREST-shaped fake (tests/fixtures/personnelRecordDb.ts) that evaluates
// the queries it is sent: embeds, `!inner`, the marker anti-join, `.or()` arms, the 1,000-row cap,
// unknown columns refused. The rules:
//   - a peer's payload carries NO reputation, averageRating, role id, Discord id, permissions, admin
//     or personnel notes, voice channel, watermark, timezone, date format — anywhere (a deep scan,
//     and a scan of the JSON for the fixture's marker strings);
//   - conduct is ABSENT without self or user:manage:conduct_record; clearance follows the strip;
//     markers only for self or admin:user:manage_clearance; clearance history the same;
//   - operations: rows and count through the viewer's visibility IN SQL (clearance, the marker
//     anti-join, the operations:manage / owner bypass) — equal to viewerCanSeeOperation over the
//     same rows; absent while the module is off or without operations:view;
//   - request rows only for the member or a board reader; everyone gets the org-scoped count;
//   - a section whose read fails says `unavailable`, never [] or 0.

const h = vi.hoisted(() => ({
    db: null as unknown as ReturnType<typeof import('./fixtures/personnelRecordDb').makeRecordDb>,
    /** A module switch as the reader reads it: on, off, or null = could not be read. */
    opsOn: true as boolean | null,
    govOn: true as boolean | null,
    asked: [] as string[],
    /** The owed-grant reader's answer (undefined: the real read; 'throw': a failed read). */
    owed: undefined as unknown,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.db.client.from(t), channel: () => ({ httpSend: async () => ({ success: true }) }), removeChannel: () => undefined },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    moduleSwitchOf: async (_org: string, key: string) => {
        h.asked.push(key);
        return key === 'operations' ? h.opsOn : key === 'government' ? h.govOn : true;
    },
}));

vi.mock('../lib/db/peopleOpsReads/clearanceGrant', async (importOriginal) => {
    const real = await importOriginal<typeof import('../lib/db/peopleOpsReads/clearanceGrant')>();
    return {
        ...real,
        readRecordOwedClearance: async (...a: Parameters<typeof real.readRecordOwedClearance>) => {
            if (h.owed === undefined) return real.readRecordOwedClearance(...a);
            if (h.owed === 'throw') throw new Error('owed grant unreadable');
            return h.owed as Awaited<ReturnType<typeof real.readRecordOwedClearance>>;
        },
    };
});

const { getPersonnelRecord } = await import('../lib/db/memberRecord');
const { USER_SELECT_QUERY } = await import('../lib/db/users');
const { viewerCanSeeOperation } = await import('../lib/opVisibility');

const CTX = { clientRoleId: CLIENT_ROLE };
const read = async (viewerRow: Record<string, unknown>, target = SUBJECT): Promise<PersonnelRecord> => {
    const rec = await getPersonnelRecord(ORG, target, viewerOf(viewerRow), CTX);
    if (!rec) throw new Error('expected a record');
    return JSON.parse(JSON.stringify(rec)) as PersonnelRecord; // what res.json puts on the wire
};

/** Every key anywhere in the payload, with its path. */
function keysOf(v: unknown, path = '$', out: Array<[string, string]> = []): Array<[string, string]> {
    if (Array.isArray(v)) v.forEach((x, i) => keysOf(x, `${path}[${i}]`, out));
    else if (v && typeof v === 'object') {
        for (const [k, x] of Object.entries(v)) { out.push([k, `${path}.${k}`]); keysOf(x, `${path}.${k}`, out); }
    }
    return out;
}

const NEVER_KEYS = [
    'reputation', 'averageRating', 'roleId', 'discordId', 'permissions', 'adminNotes', 'personnelNotes',
    'voiceChannelName', 'tokensValidFrom', 'timezone', 'dateFormat', 'homeLayout', 'rsiVerificationCode',
    'admin_notes', 'personnel_notes', 'discord_id', 'tokens_valid_from', 'voice_channel_name', 'unheld',
    'organization_id', 'clientRating', 'client_rating', 'location', 'lastActiveAt',
];

beforeEach(() => {
    h.db = makeRecordDb();
    seedRecordOrg(h.db.state, USER_SELECT_QUERY);
    h.opsOn = true;
    h.govOn = true;
    h.asked = [];
    h.owed = undefined;
});

describe('a peer receives the file and nothing else', () => {
    it('no forbidden key anywhere, and no fixture secret in the JSON', async () => {
        const rec = await read(VIEWERS.peer());
        const bad = keysOf(rec).filter(([k]) => NEVER_KEYS.includes(k));
        expect(bad).toEqual([]);
        const text = JSON.stringify(rec);
        for (const s of [SECRET.adminNote, SECRET.personnelNote, SECRET.discordId, SECRET.watermark, SECRET.voice, SECRET.zone, SECRET.rsiCode, SECRET.hiddenIntro, 'LOC-SECRET', 'CONDUCT-REASON-1', 'OTHER-ORG-ROW']) {
            expect(text, s).not.toContain(s);
        }
        // `role` is only an operation row's requested seat, never the member's tier.
        expect(rec.subject).not.toHaveProperty('role');
    });

    it('the subject is the chip plus the header, rebuilt field by field', async () => {
        const rec = await read(VIEWERS.peer());
        expect(Object.keys(rec.subject).sort()).toEqual([
            'avatarUrl', 'callsign', 'id', 'isSelf', 'memberSince', 'name', 'position', 'positions', 'probationEnd',
            'rank', 'rsiHandle', 'tenureSince', 'unit',
        ]);
        expect(rec.subject).toMatchObject({
            id: SUBJECT, callsign: 'Kestrel', rsiHandle: `Handle${SUBJECT}`, isSelf: false,
            rank: { name: 'Petty Officer' }, unit: { id: 11, name: 'Rescue 3' },
            positions: [{ id: 21, name: 'Flight Lead' }, { id: 22, name: 'Medic' }],
            memberSince: '2021-07-14T10:00:00.000Z',
        });
        // probation for a peer: tests/probationVisibility.test.ts
    });

    it('conduct and clearance are ABSENT for a stock member (not greyed, not empty)', async () => {
        const rec = await read(VIEWERS.peer());
        expect(rec).not.toHaveProperty('conduct');
        expect(rec).not.toHaveProperty('clearance');
    });

    it('a roster-only staff role gets the same file shape with neither', async () => {
        const rec = await read(VIEWERS.rosterOnly());
        expect(rec).not.toHaveProperty('conduct');
        expect(rec).not.toHaveProperty('clearance');
        expect(rec).not.toHaveProperty('operations');   // no operations:view
        expect(rec.counts).not.toHaveProperty('operations');
    });
});

describe('the gated sections follow the viewer', () => {
    it('HR (conduct + manage_clearance + hr:recruiter) reads conduct, clearance, markers and the history', async () => {
        const rec = await read(VIEWERS.hr());
        expect(rec.conduct).toEqual([expect.objectContaining({ id: 5, type: 'Warning', reason: 'CONDUCT-REASON-1', enteredBy: expect.objectContaining({ id: HR, name: 'Vale' }) })]);
        expect(rec.clearance).toMatchObject({ level: 3, name: 'SECRET', markers: [{ id: 3, name: 'No foreign', code: 'NOFORN' }] });
        // The history is org-scoped: the other org's row for the same user id never arrives.
        expect(rec.clearance?.history?.map((e) => e.id)).toEqual([1]);
        // Notes still never ride the record, whatever the viewer holds.
        expect(JSON.stringify(rec)).not.toContain(SECRET.personnelNote);
        expect(JSON.stringify(rec)).not.toContain(SECRET.adminNote);
    });

    it('the member reads their own conduct, clearance, markers and history', async () => {
        const rec = await read(VIEWERS.self());
        expect(rec.subject.isSelf).toBe(true);
        expect(rec.conduct).toHaveLength(1);
        expect(rec.clearance?.markers).toHaveLength(1);
        expect(rec.clearance?.history).toHaveLength(1);
    });

    it('a dispatcher reads the level but not the markers or the history', async () => {
        const rec = await read(VIEWERS.dispatcher());
        expect(rec.clearance).toEqual({ level: 3, name: 'SECRET' });
        expect(rec).not.toHaveProperty('conduct');
    });

    it('certifications and commendations carry their author; a commendation id is the AWARD row', async () => {
        const rec = await read(VIEWERS.peer());
        expect(rec.certifications).toEqual([{ id: 61, name: 'Basic Flight', icon: 'fa-plane', awardedAt: '2025-03-01T00:00:00.000Z', awardedBy: expect.objectContaining({ id: HR, name: 'Vale' }) }]);
        // Newest first; ids are user_commendations.id (what admin:revoke_commendation takes), never the catalogue's 71/72.
        expect(rec.commendations.map((c) => [c.id, c.name, c.citation])).toEqual([[902, 'Long Haul', 'Brought them home.'], [901, 'Rescue Star', 'Held the line.']]);
        expect(rec.counts).toMatchObject({ certifications: 1, commendations: 2 });
        expect(rec.specialisations).toEqual([{ id: 6, name: 'Search', icon: 'fa-search' }]);
    });
});

describe('the history', () => {
    it('is the subject\'s own org rows, newest first, with the actor as a chip, and an honest meta', async () => {
        const rec = await read(VIEWERS.peer());
        if (rec.events.state !== 'ok') throw new Error('events unavailable');
        expect(rec.events.data.map((e) => e.id)).toEqual(['e3', 'e2', 'e1']);
        const [clear, move, rank] = rec.events.data;
        expect(rank).toMatchObject({ kind: 'rank', fromLabel: 'Crewman', toLabel: 'Petty Officer', by: expect.objectContaining({ id: HR, name: 'Vale' }) });
        expect(move).toMatchObject({ kind: 'unit', by: null, bySystem: 'hr_transfer' });
        // An actor from another org is never named (the embed carries its org).
        expect(clear).toMatchObject({ kind: 'profile', field: 'intro', by: null });
        expect(rec.eventsMeta).toEqual({ cap: 200, returned: 3, saturated: false, oldestIncludedAt: '2026-09-26T10:00:00.000Z' });
        expect(rec.historySince).toBe('2026-09-26T09:00:00.000Z');
    });

    it('a full window says so', async () => {
        h.db.state.tables.member_record_events = Array.from({ length: 1200 }, (_, i) => ({
            id: `z${String(i).padStart(5, '0')}`, organization_id: ORG, user_id: SUBJECT, kind: 'rank', seat: null, field: null,
            from_label: 'A', to_label: 'B', actor_user_id: HR, actor_system: null, source: 'admin',
            created_at: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(),
        }));
        const rec = await read(VIEWERS.peer());
        expect(rec.events.state === 'ok' && rec.events.data.length).toBe(200);
        expect(rec.eventsMeta).toMatchObject({ cap: 200, returned: 200, saturated: true });
    });

    it('no release notice ⇒ no honesty line', async () => {
        h.db.state.tables.release_notices = [];
        expect((await read(VIEWERS.peer())).historySince).toBeNull();
    });
});

describe('operations — the viewer\'s visibility, in SQL', () => {
    it('a peer (clearance 2, marker 3, owner of E and I) sees A, D, E, H and I; the count is the same set, I once', async () => {
        const rec = await read(VIEWERS.peer());
        if (!rec.operations || rec.operations.state !== 'ok') throw new Error('operations unavailable');
        expect(rec.operations.data.map((o) => o.id)).toEqual(['I', 'H', 'E', 'D', 'A']);
        expect(rec.counts.operations).toEqual({ state: 'ok', data: 5 });
        expect(rec.operations.data.find((o) => o.id === 'A')).toEqual({ id: 'A', name: 'Op A', status: 'Concluded', at: '2026-01-01T00:00:00.000Z', role: 'Pilot' });
    });

    it('Each row carries its marking, so the record draws a classified operation\'s name out of a report\'s picture', async () => {
        const rec = await read(VIEWERS.peer());
        if (!rec.operations || rec.operations.state !== 'ok') throw new Error('operations unavailable');
        // D carries the caveat the peer holds; E is above their clearance, theirs; A, H and I are open.
        expect(Object.fromEntries(rec.operations.data.map((o) => [o.id, o.classified ?? null]))).toEqual({ I: null, H: null, E: true, D: true, A: null });
    });

    it('equals viewerCanSeeOperation AND the took-part rule over the same rows, for every viewer shape', async () => {
        // Fold 3: an independent oracle of the rule — Concluded, and a present mark or else neither a
        // miss nor a declined RSVP. The paged, mixed-rule differential is
        // tests/personnelRecordHistory.test.ts.
        const took = (o: Record<string, unknown>, p: Record<string, unknown>) => o.status === 'Concluded' && (
            /^(attended|late)$/i.test(String(p.attendance_status ?? ''))
            || (!/^(no.*show|excused)$/is.test(String(p.attendance_status ?? '')) && !/^declined$/i.test(String(p.rsvp_status ?? ''))));
        const viewers = [VIEWERS.peer(), VIEWERS.hr(), VIEWERS.dispatcher(), VIEWERS.self(), { ...VIEWERS.peer(), limiting_markers: [] }, { ...VIEWERS.peer(), clearance_level: null }];
        for (const row of viewers) {
            const viewer = viewerOf(row);
            const expected = (h.db.state.tables.operations)
                .filter((o) => o.organization_id === ORG)
                .filter((o) => h.db.state.tables.operation_participants.some((p) => p.operation_id === o.id && p.user_id === SUBJECT && took(o, p)))
                .filter((o) => viewerCanSeeOperation({
                    ownerId: o.owner_id as number,
                    clearanceLevel: o.clearance_level as number | null,
                    limitingMarkers: h.db.state.tables.operation_limiting_markers.filter((m) => m.operation_id === o.id).map((m) => ({ id: m.marker_id as number })),
                }, viewer))
                .map((o) => o.id).sort();
            const rec = JSON.parse(JSON.stringify(await getPersonnelRecord(ORG, SUBJECT, viewer, CTX))) as PersonnelRecord;
            if (!rec.operations || rec.operations.state !== 'ok') throw new Error('operations unavailable');
            expect(rec.operations.data.map((o) => o.id).sort(), `viewer ${viewer.id}`).toEqual(expected);
            expect(rec.counts.operations, `viewer ${viewer.id}`).toEqual({ state: 'ok', data: expected.length });
            expect(rec.operationsNext, `viewer ${viewer.id}`).toBeNull();
        }
    });

    it('the count is exact past the row window (a count never includes an op the viewer cannot open)', async () => {
        h.db.state.tables.operations = Array.from({ length: 60 }, (_, i) => ({
            id: `op${String(i).padStart(3, '0')}`, organization_id: ORG, name: `Op ${i}`, status: 'Concluded',
            created_at: new Date(Date.UTC(2026, 0, 1) + i * 3_600_000).toISOString(), owner_id: 1, clearance_level: i % 2 === 0 ? 0 : 9,
        }));
        h.db.state.tables.operation_participants = h.db.state.tables.operations.map((o) => ({ operation_id: o.id, user_id: SUBJECT, role_requested: null }));
        h.db.state.tables.operation_limiting_markers = [];
        const rec = await read(VIEWERS.peer());
        if (!rec.operations || rec.operations.state !== 'ok') throw new Error('operations unavailable');
        expect(rec.operations.data).toHaveLength(25);
        expect(rec.operations.data.every((o) => Number(o.id.slice(2)) % 2 === 0)).toBe(true);
        expect(rec.counts.operations).toEqual({ state: 'ok', data: 30 });
        // Fold 3: more exist, so the record says where the next page starts (its last row).
        expect(rec.operationsNext).toEqual({ before: rec.operations.data[24].at, beforeId: rec.operations.data[24].id });
    });

    it('is absent while the Operations module is off', async () => {
        h.opsOn = false;
        const rec = await read(VIEWERS.peer());
        expect(rec).not.toHaveProperty('operations');
        expect(rec.counts).not.toHaveProperty('operations');
        expect(h.db.state.requests.some((r) => r.table === 'operations')).toBe(false);
    });
});

describe('requests — a count for everyone, rows for the member or a board reader', () => {
    // Fold 3: the COMPLETED requests (Success, Failed, Game error) with a close time, dated by it. r3
    // is still Accepted, so it is neither counted nor listed; rx is another org's.
    it('a viewer who does not read the board (roster access only) gets the org-scoped count and no rows', async () => {
        const rec = await read(VIEWERS.rosterOnly());
        expect(rec.counts.requests).toEqual({ state: 'ok', data: 2 });
        expect(rec.requests).toEqual({ state: 'ok', data: null });
        // A count-only viewer gets no cursor: "where the next page starts" is about rows they cannot read.
        expect(rec).not.toHaveProperty('requestsNext');
        const hr = await read(VIEWERS.hr());
        expect(hr.requests).toEqual({ state: 'ok', data: null });
        expect(hr.counts.requests).toEqual({ state: 'ok', data: 2 });
    });

    it('a stock member reads the board (request:accept), so they get the rows as well', async () => {
        const rec = await read(VIEWERS.peer());
        expect(rec.requests.state === 'ok' && rec.requests.data?.map((r) => r.id)).toEqual(['r2', 'r1']);
    });

    it('the member gets their rows: id, service, status, when it closed — no client, location or rating; the list is complete', async () => {
        const rec = await read(VIEWERS.self());
        expect(rec.requests).toEqual({
            state: 'ok',
            data: [
                { id: 'r2', serviceType: 'Refuel', status: 'Failed', at: '2026-09-02T00:00:00.000Z' },
                { id: 'r1', serviceType: 'Rescue', status: 'Success', at: '2026-09-01T00:00:00.000Z' },
            ],
        });
        expect(rec.requestsNext).toBeNull();
        expect(rec.counts.requests).toEqual({ state: 'ok', data: 2 });
    });

    it('a dispatcher (board reader) gets the rows too', async () => {
        const rec = await read(VIEWERS.dispatcher());
        expect(rec.requests.state === 'ok' && rec.requests.data?.map((r) => r.id)).toEqual(['r2', 'r1']);
    });
});

describe('The member reads their own personnel notes; nobody reads admin notes', () => {
    const subjectRow = () => h.db.state.fullUserRows.find((r) => r.id === SUBJECT) as Record<string, unknown>;

    it('the member themselves: the key carries their personnel notes, and the admin note is nowhere', async () => {
        const rec = await read(VIEWERS.self());
        expect(rec.personnelNotes).toBe(`${SECRET.personnelNote}-${SUBJECT}`);
        expect(JSON.stringify(rec)).not.toContain(SECRET.adminNote);
        expect(keysOf(rec).filter(([k]) => k === 'adminNotes' || k === 'admin_notes')).toEqual([]);
    });

    it('anyone else gets no key — a peer, HR who writes the notes, a dispatcher — and no admin note', async () => {
        for (const viewer of [VIEWERS.peer(), VIEWERS.hr(), VIEWERS.dispatcher()]) {
            const rec = await read(viewer);
            expect(rec, `viewer ${String(viewer.id)}`).not.toHaveProperty('personnelNotes');
            const text = JSON.stringify(rec);
            expect(text).not.toContain(SECRET.personnelNote);
            expect(text).not.toContain(SECRET.adminNote);
        }
    });

    it('blank or empty notes: no key, never an empty string', async () => {
        subjectRow().personnel_notes = '   ';
        expect(await read(VIEWERS.self())).not.toHaveProperty('personnelNotes');
        subjectRow().personnel_notes = null;
        expect(await read(VIEWERS.self())).not.toHaveProperty('personnelNotes');
    });

    it('A stored [[ token in the notes reaches the member as their projection, never its characters', async () => {
        const target = '5a000000-0000-4000-8000-000000000003';
        subjectRow().personnel_notes = `See [[page:${target}#nidAAAA0001]].`;
        const rec = await read(VIEWERS.self());
        expect(rec.personnelNotes).toBe('See [[page#nidAAAA0001]].');
        expect(rec.staffNoteLinks).toEqual({ personnelNotes: [{ text: 'See ' }, { link: { kind: 'page', nid: 'nidAAAA0001' } }, { text: '.' }] });
        expect(JSON.stringify(rec)).not.toContain(target);
    });
});

describe('A probation line in the history is filtered IN SQL for a viewer who may not read probation', () => {
    const PROBATION_LINE = {
        id: 'e4', organization_id: ORG, user_id: SUBJECT, kind: 'profile', seat: null, field: 'probation', from_label: null,
        to_label: null, actor_user_id: HR, actor_system: null, source: 'admin', created_at: '2026-09-26T12:30:00.000Z',
    };
    beforeEach(() => { h.db.state.tables.member_record_events.push(PROBATION_LINE); });
    const ids = (rec: PersonnelRecord) => (rec.events.state === 'ok' ? rec.events.data.map((e) => e.id) : 'unavailable');

    it('a peer (hr:view and operations:view, Member defaults) and a dispatcher: no probation line, and the meta counts without it', async () => {
        for (const viewer of [VIEWERS.peer(), VIEWERS.dispatcher()]) {
            const rec = await read(viewer);
            expect(ids(rec)).toEqual(['e3', 'e2', 'e1']);
            expect(rec.eventsMeta).toEqual({ cap: 200, returned: 3, saturated: false, oldestIncludedAt: '2026-09-26T10:00:00.000Z' });
        }
        // In SQL, on the events query itself: the meta is computed on the same rows.
        const eventReads = h.db.state.requests.filter((r) => r.table === 'member_record_events');
        expect(eventReads.every((r) => r.calls.some(([m, f]) => m === 'or' && f === 'field.is.null,field.neq.probation'))).toBe(true);
    });

    it('the member and HR (the probation readers) see it; every other line still arrives for everyone', async () => {
        for (const viewer of [VIEWERS.self(), VIEWERS.hr()]) {
            const rec = await read(viewer);
            expect(ids(rec)).toEqual(['e4', 'e3', 'e2', 'e1']);
            expect(rec.eventsMeta).toMatchObject({ returned: 4 });
        }
    });

    it('an admin:user:update holder with nothing else from HR sees it too (PROBATION_VISIBLE_PERMS is one list)', async () => {
        const editor = fullUserRow(33, { role_id: 8, __perms: ['user:view:roster', 'admin:user:update'] });
        expect(ids(await read(editor))).toEqual(['e4', 'e3', 'e2', 'e1']);
    });
});

describe('a section that cannot be read says so', () => {
    it.each([
        ['member_record_events', (r: PersonnelRecord) => { expect(r.events).toEqual({ state: 'unavailable' }); expect(r.eventsMeta).toBeNull(); }],
        ['user_hr_position_history', (r: PersonnelRecord) => expect(r.positions).toEqual({ state: 'unavailable' })],
        // A missing relation (pre-migration) is a failed read too, never 'no positions held' (the HR half reads the holdings).
        ['user_hr_position_history:42P01', (r: PersonnelRecord) => expect(r.positions).toEqual({ state: 'unavailable' })],
        // Fold 3: the requests section reads service_requests as its parent (the responder row is the join).
        ['service_requests', (r: PersonnelRecord) => { expect(r.counts.requests).toEqual({ state: 'unavailable' }); expect(r.requests).toEqual({ state: 'unavailable' }); expect(r).not.toHaveProperty('requestsNext'); }],
        ['operations', (r: PersonnelRecord) => { expect(r.operations).toEqual({ state: 'unavailable' }); expect(r.counts.operations).toEqual({ state: 'unavailable' }); expect(r).not.toHaveProperty('operationsNext'); }],
    ] as const)('%s fails → unavailable, and the rest still arrives', async (table, check) => {
        const [name, code] = table.split(':');
        h.db.state.fail[name] = { code: code ?? '57014', message: 'canceling statement due to statement timeout' };
        const rec = await read(VIEWERS.self());
        check(rec);
        expect(rec.subject.id).toBe(SUBJECT);
        expect(rec.commendations).toHaveLength(2);
    });

    it('the member\'s own profile read failing is `null` (their editor says so); the callsign falls back', async () => {
        h.db.state.fail.member_profiles = { code: '57014', message: 'timeout' };
        const rec = await read(VIEWERS.self());
        expect(rec.profile).toBeNull();
        expect(rec.profileUnavailable).toBe(true);
    });
});


describe('A profile that could not be read is SAID, never the bytes of "offered nothing"', () => {
    it('a peer\'s read of a failed profile: profile null AND profileUnavailable', async () => {
        h.db.state.fail.member_profiles = { code: '57014', message: 'timeout' };
        const rec = await read(VIEWERS.hr());
        expect(rec.profile).toBeNull();
        expect(rec.profileUnavailable).toBe(true);
        expect(rec.subject.callsign).toBe('Kestrel'); // the roster's embed still names them
    });

    it('a member who offered nothing (no row) reads profile null with NO flag: hidden ≡ empty stays one answer', async () => {
        const rec = await read(VIEWERS.hr(), PEER);
        expect(rec.profile).toBeNull();
        expect(rec).not.toHaveProperty('profileUnavailable');
    });

    it('everything hidden reads exactly like no row at all (the flag is about the READ, not the content)', async () => {
        h.db.state.tables.member_profiles.push({
            user_id: PEER, organization_id: ORG, callsign: null, intro: 'HIDDEN-PEER', intro_shown: false,
            week_days: 5, week_note: 'x', week_shown: false, tz_shown: false, updated_at: '2026-09-01T00:00:00.000Z', updated_by: PEER,
        });
        const hidden = await read(VIEWERS.hr(), PEER);
        h.db.state.tables.member_profiles = h.db.state.tables.member_profiles.filter((r) => r.user_id !== PEER);
        const none = await read(VIEWERS.hr(), PEER);
        expect(hidden.profile).toBeNull();
        expect(hidden).not.toHaveProperty('profileUnavailable');
        expect(JSON.stringify({ p: hidden.profile, f: hidden.profileUnavailable })).toBe(JSON.stringify({ p: none.profile, f: none.profileUnavailable }));
    });
});

describe('Government seats ride only while the module is on AND the viewer holds gov:view', () => {
    const GOV_ROW = {
        kind: 'government', id: 7, organization_id: ORG, user_id: SUBJECT, position_id: 91, position_name: 'Speaker',
        position_description: null, position_icon: null, started_at: '2026-02-01T00:00:00.000Z', ended_at: null, end_reason: null,
    };
    const govViewer = () => fullUserRow(HR, {
        role_id: HR_ROLE,
        __perms: ['user:view:roster', 'hr:view', 'gov:view'],
    });
    const seats = (rec: PersonnelRecord) => (rec.positions.state === 'ok' ? rec.positions.data.map((p) => `${p.kind}:${p.positionName}`) : 'unavailable');
    const positionReads = () => h.db.state.requests.filter((r) => r.table === 'user_position_history_unified');

    beforeEach(() => { h.db.state.tables.user_position_history_unified.push(GOV_ROW); });

    it('on, with gov:view: the seat is on the record (the view read for Government rows only: an allowlist)', async () => {
        expect(seats(await read(govViewer()))).toEqual(['government:Speaker', 'hr:Flight Lead']);
        expect(positionReads()[0].calls).toEqual(expect.arrayContaining([['eq', 'kind', 'government']]));
    });

    it('a Government read that fails is the section unavailable, never the HR half alone', async () => {
        h.db.state.fail.user_position_history_unified = { code: '42P01', message: 'relation does not exist' };
        expect((await read(govViewer())).positions).toEqual({ state: 'unavailable' });
    });

    it('OFF for the org: no Government seat, and the view is never read (the HR half is the holdings)', async () => {
        h.govOn = false;
        expect(seats(await read(govViewer()))).toEqual(['hr:Flight Lead']);
        expect(positionReads()).toEqual([]);
    });

    it('on, but the viewer lacks gov:view (a custom role; the member themselves): no Government seat, and the switch is not even asked', async () => {
        expect(seats(await read(VIEWERS.hr()))).toEqual(['hr:Flight Lead']);
        expect(seats(await read(VIEWERS.self()))).toEqual(['hr:Flight Lead']);
        expect(h.asked).not.toContain('government');
    });

    it('a switch that could not be read: the section is unavailable, never a list that silently lacks the seats', async () => {
        h.govOn = null;
        const rec = await read(govViewer());
        expect(rec.positions).toEqual({ state: 'unavailable' });
        expect(positionReads()).toEqual([]);
        expect(rec.subject.id).toBe(SUBJECT); // the rest still arrives
    });
});

describe('An Operations switch that could not be read is unavailable, never "module off"', () => {
    it('unreadable: the rows and the count are unavailable, and no operations query runs', async () => {
        h.opsOn = null;
        const rec = await read(VIEWERS.peer());
        expect(rec.operations).toEqual({ state: 'unavailable' });
        expect(rec.counts.operations).toEqual({ state: 'unavailable' });
        expect(h.db.state.requests.some((r) => r.table === 'operations')).toBe(false);
    });

    it('off: still absent (the module-off shape), and a viewer without operations:view never asks', async () => {
        h.opsOn = false;
        expect(await read(VIEWERS.peer())).not.toHaveProperty('operations');
        h.asked = [];
        h.opsOn = null;
        const roster = await read(VIEWERS.rosterOnly());
        expect(roster).not.toHaveProperty('operations');
        expect(roster.counts).not.toHaveProperty('operations');
        expect(h.asked).not.toContain('operations');
    });
});

describe('No current clearance level: the member and a clearance officer still read the markers and the history', () => {
    const subjectRow = () => h.db.state.fullUserRows.find((r) => r.id === SUBJECT) as Record<string, unknown>;
    beforeEach(() => { subjectRow().clearance_level = null; subjectRow().clearance_level_id = null; });

    it('the member: level null, their markers and their history (a revoked level keeps its trail)', async () => {
        const rec = await read(VIEWERS.self());
        expect(rec.clearance).toEqual({
            level: null, name: null,
            markers: [{ id: 3, name: 'No foreign', code: 'NOFORN', description: 'x' }],
            history: [expect.objectContaining({ id: 1, changesDescription: 'Updated' })],
        });
    });

    it('a clearance officer (admin:user:manage_clearance) reads the same', async () => {
        const rec = await read(VIEWERS.hr());
        expect(rec.clearance).toMatchObject({ level: null, name: null, markers: [{ id: 3 }], history: [{ id: 1 }] });
    });

    it('a level reader who is not a clearance officer and a peer read nothing: the key is absent', async () => {
        expect(await read(VIEWERS.dispatcher())).not.toHaveProperty('clearance');
        expect(await read(VIEWERS.peer())).not.toHaveProperty('clearance');
    });

    it('no level, no markers and no history: nothing to show, the key is absent even for the member', async () => {
        subjectRow().limiting_markers = [];
        h.db.state.tables.clearance_history = [];
        expect(await read(VIEWERS.self())).not.toHaveProperty('clearance');
    });

    it('markers alone (a level of null set with markers) still ride', async () => {
        h.db.state.tables.clearance_history = [];
        const rec = await read(VIEWERS.self());
        expect(rec.clearance).toEqual({ level: null, name: null, markers: [expect.objectContaining({ id: 3 })], history: [] });
    });
});

describe('A clearance history that could not be read is SAID, never dropped', () => {
    const subjectRow = () => h.db.state.fullUserRows.find((r) => r.id === SUBJECT) as Record<string, unknown>;
    const failHistory = () => { h.db.state.fail.clearance_history = { code: '57014', message: 'canceling statement due to statement timeout' }; };

    it('with a level: the level and markers still ride, the history slot says unavailable', async () => {
        failHistory();
        const rec = await read(VIEWERS.self());
        expect(rec.clearance).toEqual({
            level: 3, name: 'SECRET',
            markers: [expect.objectContaining({ id: 3 })],
            historyUnavailable: true,
        });
        expect(rec.clearance).not.toHaveProperty('history');
        const hr = await read(VIEWERS.hr());
        expect(hr.clearance).toMatchObject({ level: 3, historyUnavailable: true });
    });

    it('no level, no markers: the card is still built in that state (never the bytes of "never held one")', async () => {
        subjectRow().clearance_level = null;
        subjectRow().clearance_level_id = null;
        subjectRow().limiting_markers = [];
        failHistory();
        expect((await read(VIEWERS.self())).clearance).toEqual({ level: null, name: null, markers: [], historyUnavailable: true });
        expect((await read(VIEWERS.hr())).clearance).toEqual({ level: null, name: null, markers: [], historyUnavailable: true });
        // The same member with the read succeeding and nothing on it: no card at all.
        h.db.state.fail.clearance_history = undefined;
        h.db.state.tables.clearance_history = [];
        expect(await read(VIEWERS.self())).not.toHaveProperty('clearance');
    });

    it('a viewer who may not read the history never sees it fail: no flag, and no read is sent', async () => {
        failHistory();
        expect((await read(VIEWERS.dispatcher())).clearance).toEqual({ level: 3, name: 'SECRET' });
        expect(await read(VIEWERS.peer())).not.toHaveProperty('clearance');
        subjectRow().clearance_level = null;
        subjectRow().clearance_level_id = null;
        expect(await read(VIEWERS.dispatcher())).not.toHaveProperty('clearance');
        expect(h.db.state.requests.some((r) => r.table === 'clearance_history')).toBe(false);
    });

    it('a read that succeeded carries no flag', async () => {
        const rec = await read(VIEWERS.self());
        expect(rec.clearance).not.toHaveProperty('historyUnavailable');
        expect(rec.clearance?.history).toHaveLength(1);
    });
});

describe('An owed clearance grant rides the record for a clearance writer alone', () => {
    const OWED = { level: { id: 9, name: 'L4 · Secret' }, held: false, mayGrant: true };
    it('a clearance writer on another record reads the level owed; the member, a dispatcher and a peer read nothing', async () => {
        h.owed = OWED;
        expect((await read(VIEWERS.hr())).owedClearance).toEqual({ state: 'ok', data: OWED });
        expect(await read(VIEWERS.self())).not.toHaveProperty('owedClearance');
        expect(await read(VIEWERS.dispatcher())).not.toHaveProperty('owedClearance');
        expect(await read(VIEWERS.peer())).not.toHaveProperty('owedClearance');
    });

    it('none owed (the real read: no open grant row): the key is absent', async () => {
        expect(await read(VIEWERS.hr())).not.toHaveProperty('owedClearance');
    });

    it('a read that could not be told is unavailable, never nothing', async () => {
        h.owed = 'throw';
        expect((await read(VIEWERS.hr())).owedClearance).toEqual({ state: 'unavailable' });
    });
});

describe('who the record is about', () => {
    it('the reader itself refuses a Client viewer and a non-staff peer (belts under the handler)', async () => {
        await expect(getPersonnelRecord(ORG, SUBJECT, viewerOf(VIEWERS.client()), CTX)).resolves.toBeNull();
        await expect(getPersonnelRecord(ORG, SUBJECT, viewerOf(VIEWERS.noStaff()), CTX)).resolves.toBeNull();
    });

    it('an unknown Client role id refuses every record, a staff subject read by a staff viewer included (fail closed, never the staff test)', async () => {
        await expect(getPersonnelRecord(ORG, 50, viewerOf(VIEWERS.peer()), { clientRoleId: null })).resolves.toBeNull();
        await expect(getPersonnelRecord(ORG, SUBJECT, viewerOf(VIEWERS.peer()), { clientRoleId: null })).resolves.toBeNull();
        await expect(getPersonnelRecord(ORG, SUBJECT, viewerOf(VIEWERS.peer()), CTX)).resolves.not.toBeNull();
    });

    it('a missing org fails closed', async () => {
        await expect(getPersonnelRecord('', SUBJECT, viewerOf(VIEWERS.peer()), CTX)).rejects.toThrow(/organizationId is required/);
    });

    it('the peer-owned op E rides only for its owner', async () => {
        const hr = await read(VIEWERS.hr());
        expect(hr.operations?.state === 'ok' && hr.operations.data.map((o) => o.id)).not.toContain('E');
        const peer = await read(VIEWERS.peer());
        expect(peer.operations?.state === 'ok' && peer.operations.data.map((o) => o.id)).toContain('E');
        void PEER;
    });
});
