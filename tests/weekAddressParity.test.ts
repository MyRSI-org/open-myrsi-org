import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The week: every row's link passes isNotificationLink and parses to that kind's record with the row's id; a row whose link
// could not be sent is dropped (the kind `partial`), never sent. The owed tag carries exactly the links naming a record of a
// kind the week reads, matched by parseAddress, the verb by source. Each kind's lane adds its sample rows to the per-kind
// check.
// =============================================================================

const h = vi.hoisted(() => ({
    fake: null as null | { client: { from: (t: string) => unknown } },
    owed: [] as Array<{ link: string | null; source: string | null; type: string }>,
}));

vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/supabaseServer')>();
    return { ...actual, supabase: { from: (t: string) => { if (!h.fake) throw new Error('no fake'); return h.fake.client.from(t); } } };
});
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    isClientCaller: async () => false,
    placedClientRoleId: async () => 1,
    moduleSwitchOf: async () => true,
}));

import { runWeek } from '../lib/db/week/run';
import { readWeekOwed } from '../lib/db/week/owed';
import { liveGateMaps } from '../api/actions/search';
import { _resetSearchSlots } from '../lib/db/search/limits';
import { ENTITY_VIEWS, parseAddress } from '../lib/addressable';
import { isNotificationLink } from '../lib/notificationSpine';
import { WEEK_KINDS, WEEK_KIND_SPECS, WEEK_READ_KINDS, WEEK_ID_SHAPES } from '../lib/week/kinds';
import { WEEK_ADAPTERS } from '../lib/db/week/registry';
import { fixtureAdapter, filterOf, recordingClient, registryOf, rowOf, VIEWERS, WINDOW, NOW, ORG } from './fixtures/weekWorld';

const OP = '0b0b0b0b-0000-4000-8000-000000000001';
const EV = '0e0e0e0e-0000-4000-8000-000000000004';

beforeEach(() => {
    h.owed = [];
    _resetSearchSlots();
    h.fake = recordingClient((q) => (q.table === 'notifications' ? { data: h.owed.slice(0, filterOf(q, 'limit') as number), error: null } : { data: [], error: null }));
});

describe('each kind names a record the scheme knows', () => {
    it('every kind\'s record is an addressable entity, or none (a page link)', () => {
        for (const k of WEEK_KINDS) {
            const e = WEEK_KIND_SPECS[k].entity;
            if (e !== null) expect(Object.keys(ENTITY_VIEWS), k).toContain(e);
        }
        expect(WEEK_KIND_SPECS.operation.entity).toBe('operation');
        expect(WEEK_KIND_SPECS.event.entity).toBe('event');
    });

    it('every read kind has an id shape, and its record parses from its own link with that id', () => {
        expect(Object.keys(WEEK_ID_SHAPES).sort()).toEqual([...WEEK_READ_KINDS].sort());
        for (const k of WEEK_READ_KINDS as readonly string[]) expect(WEEK_ADAPTERS[k as never], k).not.toBeNull();
    });
});

describe('a row is sent only with a link of the scheme', () => {
    it('a link outside the scheme is dropped, never sent, and the kind says it is partial', async () => {
        const answer = await runWeek({
            organizationId: ORG, viewer: VIEWERS.member as never, scope: 'org', window: WINDOW, zoneSource: 'utc', kinds: null, also: [],
            maps: await liveGateMaps(), nowMs: NOW, adapters: registryOf({
                operation: fixtureAdapter('operation', {
                    rows: () => [
                        rowOf('operation', OP, '2026-11-24T20:00:00.000Z', { link: `?view=operation-detail&operation=${OP}` }),
                        rowOf('operation', 'evil', '2026-11-24T21:00:00.000Z', { link: 'https://evil.example/x' }),
                    ],
                }),
            }),
        });
        expect(answer.groups[0].state).toBe('partial');
        expect(answer.groups[0].rows.map((r) => r.link)).toEqual([`?view=operation-detail&operation=${OP}`]);
        for (const r of answer.groups[0].rows) {
            expect(isNotificationLink(r.link)).toBe(true);
            expect(parseAddress(r.link).entity).toEqual({ kind: 'operation', id: r.id });
        }
    });
});

describe('the owed tag matches by the record its link names', () => {
    it('only links naming a read kind\'s record, deduplicated, the verb by source and type', async () => {
        h.owed = [
            { link: `?view=operation-detail&operation=${OP}`, source: 'operation', type: 'readiness' },
            { link: `?view=operation-detail&operation=${OP}&tab=seats`, source: 'government', type: 'bill_vote_open' },
            { link: `?view=operation-detail&operation=${OP}&tab=crew`, source: 'government', type: 'vote' },
            { link: `?view=operation-detail&operation=${OP}`, source: 'operation', type: 'again' },
            { link: `?view=event-detail&event=${EV}`, source: 'event', type: 'answer' },
            { link: 'operations', source: 'operation', type: 'page' },
            { link: 'javascript:alert(1)', source: 'operation', type: 'bad' },
        ];
        expect(await readWeekOwed(ORG, 10, new Set(['operation']))).toEqual([
            { link: `?view=operation-detail&operation=${OP}`, verb: 'Reply' },
            { link: `?view=operation-detail&operation=${OP}&tab=seats`, verb: 'Vote' },
            { link: `?view=operation-detail&operation=${OP}&tab=crew`, verb: 'Action required' },
        ]);
        expect(await readWeekOwed(ORG, 10, new Set(['operation', 'event']))).toContainEqual({ link: `?view=event-detail&event=${EV}`, verb: 'Action required' });
    });
});

// ── The real rows of the fixture world (tests/fixtures/weekOpsWorld.ts) ──────────────────────────────────────
import { opsEventsWorld, OPS, EVS } from './fixtures/weekOpsWorld';

describe('operation and event: every row links to its own record', () => {
    const read = async (viewer: unknown, scope: 'mine' | 'unit' | 'org', also: Array<'owed' | 'free'> = []) => runWeek({
        organizationId: ORG, viewer: viewer as never, scope, window: WINDOW, zoneSource: 'utc', kinds: ['operation', 'event'], also,
        maps: await liveGateMaps(), nowMs: NOW,
    });

    it('each row of each scope passes the scheme and parses to its kind\'s record with the row\'s id, an id of its shape', async () => {
        h.fake = { client: opsEventsWorld().supabase };
        let seen = 0;
        for (const viewer of [VIEWERS.member, VIEWERS.dispatcher]) {
            for (const scope of ['mine', 'unit', 'org'] as const) {
                for (const g of (await read(viewer, scope)).groups) {
                    for (const r of g.rows) {
                        seen++;
                        expect(isNotificationLink(r.link), r.link).toBe(true);
                        expect(parseAddress(r.link).entity, r.link).toEqual({ kind: WEEK_KIND_SPECS[r.kind].entity, id: r.id });
                        expect(WEEK_ID_SHAPES[r.kind as 'operation' | 'event'].test(r.id), r.id).toBe(true);
                    }
                }
            }
        }
        expect(seen).toBeGreaterThan(40);
    });

    it('the owed tag carries a week operation\'s and event\'s owed rows, matched by the record each names', async () => {
        const world = opsEventsWorld();
        world.tables.notifications = [
            { organization_id: ORG, user_id: 10, kind: 'action', resolved_at: null, created_at: '2026-11-20T00:00:00.000Z', link: `?view=operation-detail&operation=${OPS.roster}`, source: 'operation', type: 'readiness' },
            { organization_id: ORG, user_id: 10, kind: 'action', resolved_at: null, created_at: '2026-11-20T00:01:00.000Z', link: `?view=event-detail&event=${EVS.org}`, source: 'event', type: 'answer' },
            { organization_id: ORG, user_id: 10, kind: 'action', resolved_at: null, created_at: '2026-11-20T00:02:00.000Z', link: '?view=requests', source: 'request', type: 'triage' },
        ];
        h.fake = { client: world.supabase };
        const answer = await read(VIEWERS.member, 'mine', ['owed']);
        expect(answer.owed).toEqual([
            { link: `?view=operation-detail&operation=${OPS.roster}`, verb: 'Reply' },
            { link: `?view=event-detail&event=${EVS.org}`, verb: 'Action required' },
        ]);
        const rows = answer.groups.flatMap((g) => g.rows);
        for (const o of answer.owed ?? []) expect(rows.some((r) => parseAddress(r.link).entity?.id === parseAddress(o.link).entity?.id), o.link).toBe(true);
    });
});

// ── Each row links to the page that shows it (tests/fixtures/weekDutyWorld.ts) ───────────────────────────
import { dutyWorld, DUTY_VIEWERS, W } from './fixtures/weekDutyWorld';
import { coverLink } from '../lib/db/dutyWatches';

describe('watch and shift: every row links to its page of the scheme', () => {
    const read = async (viewer: unknown, scope: 'mine' | 'unit' | 'org') => runWeek({
        organizationId: ORG, viewer: viewer as never, scope, window: WINDOW, zoneSource: 'utc', kinds: ['watch', 'shift'], also: [],
        maps: await liveGateMaps(), nowMs: NOW,
    });

    it('a watch to the cover at the week holding its start, a shift to the roster; each passes the scheme, an id of its shape', async () => {
        h.fake = { client: dutyWorld().supabase };
        let seen = 0;
        for (const viewer of [DUTY_VIEWERS.member, DUTY_VIEWERS.dispatcher]) {
            for (const scope of ['mine', 'unit', 'org'] as const) {
                for (const g of (await read(viewer, scope)).groups) {
                    for (const r of g.rows) {
                        seen++;
                        expect(isNotificationLink(r.link), r.link).toBe(true);
                        const address = parseAddress(r.link);
                        expect(address.view, r.link).toBe('roster');
                        expect(address.entity, r.link).toBeUndefined();
                        expect(r.link).toBe(r.kind === 'watch' ? coverLink(r.at) : '?view=roster');
                        expect(WEEK_ID_SHAPES[r.kind as 'watch' | 'shift'].test(r.id), r.id).toBe(true);
                    }
                }
            }
        }
        expect(seen).toBeGreaterThan(20);
    });

    it("the cover's link names the slot's start instant, never a UTC day; neither kind names a record the owed tag could match", async () => {
        h.fake = { client: dutyWorld().supabase };
        const row = (await read(DUTY_VIEWERS.member, 'mine')).groups.flatMap((g) => g.rows).find((r) => r.id === W.mine);
        expect(row?.link).toBe('?view=roster&tab=cover&week=2026-11-24T1800Z');
        expect(WEEK_KIND_SPECS.watch.entity).toBeNull();
        expect(WEEK_KIND_SPECS.shift.entity).toBeNull();
    });
});

// ── Each row links to the record its notice links to (tests/fixtures/weekGovWorld.ts) ──────
import { govWorld, GOV_VIEWERS, NOTIFICATIONS, B, M, E } from './fixtures/weekGovWorld';
import { owedRecordKeyOf } from '../lib/db/week/owed';
import { WEEK_GOV_OWED_RECORDS, WEEK_OWED_VOTE_TYPES } from '../lib/week/kinds';
import { GOVERNMENT_VOTE_TYPES } from '../lib/db/sweeps/watch';
import { electionLink, billLink, motionLink, officeLink } from '../lib/governmentLinks';

describe('government and era: every row links to its record, the owed vote matched by the Government record its link names', () => {
    const read = async (viewer: unknown, scope: 'mine' | 'org', also: Array<'owed' | 'free'> = []) => runWeek({
        organizationId: ORG, viewer: viewer as never, scope, window: WINDOW, zoneSource: 'utc', kinds: ['government', 'era'], also,
        maps: await liveGateMaps(), nowMs: NOW,
    });

    it("each row passes the scheme, an id of its shape, and its link names the record its id names (the notice's own link)", async () => {
        h.fake = { client: govWorld().supabase };
        let seen = 0;
        for (const viewer of [GOV_VIEWERS.member, GOV_VIEWERS.admin]) {
            for (const scope of ['mine', 'org'] as const) {
                for (const g of (await read(viewer, scope)).groups) {
                    for (const r of g.rows) {
                        seen++;
                        expect(isNotificationLink(r.link), r.link).toBe(true);
                        expect(WEEK_ID_SHAPES[r.kind as 'government' | 'era'].test(r.id), r.id).toBe(true);
                        const address = parseAddress(r.link);
                        expect(address.entity, r.link).toBeUndefined();
                        if (r.kind === 'era') {
                            expect(r.link).toBe('?view=logistics-era');
                            continue;
                        }
                        const [record, id] = r.id.split(':');
                        expect(address.view, r.link).toBe('government');
                        expect(address.govRecord, r.link).toEqual({ kind: record, id });
                        const n = Number(id);
                        const notice = record === 'election' ? electionLink(n) : record === 'motion' ? motionLink(n) : record === 'office' ? officeLink(n) : null;
                        if (notice !== null) expect(r.link).toBe(notice);
                        else expect([billLink(n), billLink(n, 'statute')]).toContain(r.link);
                    }
                }
            }
        }
        expect(seen).toBeGreaterThan(20);
    });

    it("the owed tag carries the member's owed votes and the election's, each matching a week row by its Government record", async () => {
        // The member's two owed votes alone (the world's other notices are tested by weekMatrix and weekNoOracle).
        const world = govWorld({ noNotices: true, notifications: NOTIFICATIONS.slice(0, 2) });
        world.tables.notifications.push({
            id: 99, organization_id: ORG, user_id: 10, kind: 'action', resolved_at: null, created_at: '2026-11-20T00:05:00.000Z',
            source: 'government', source_id: `election:${E.open}`, type: 'election_voting_open', link: electionLink(E.open),
        }, {
            id: 98, organization_id: ORG, user_id: 10, kind: 'action', resolved_at: null, created_at: '2026-11-20T00:06:00.000Z',
            source: 'government', source_id: 'position:5', type: 'seat_vacant', link: officeLink(5),
        });
        h.fake = { client: world.supabase };
        const answer = await read(GOV_VIEWERS.member, 'mine', ['owed']);
        expect(answer.owed).toEqual([
            { link: billLink(B.owed), verb: 'Vote' },
            { link: motionLink(M.owed), verb: 'Vote' },
            { link: electionLink(E.open), verb: 'Vote' },
        ]);
        const rows = answer.groups.flatMap((g) => g.rows);
        const recordOf = (link: string) => JSON.stringify(parseAddress(link).govRecord);
        for (const o of answer.owed ?? []) expect(rows.some((r) => recordOf(r.link) === recordOf(o.link)), o.link).toBe(true);
    });

    it('a Government record is the owed key only for the three a vote is owed on, and only while government is read', async () => {
        expect(owedRecordKeyOf(billLink(7))).toBe('government:bill');
        expect(owedRecordKeyOf(officeLink(7))).toBe('government:office');
        expect(owedRecordKeyOf('?view=operation-detail&operation=0b0b0b0b-0000-4000-8000-000000000001')).toBe('operation');
        expect(owedRecordKeyOf('government')).toBeUndefined();
        expect([...WEEK_GOV_OWED_RECORDS]).toEqual(['election', 'bill', 'motion']);
        h.owed = [{ link: billLink(7), source: 'government', type: 'bill_vote_open' }];
        h.fake = recordingClient((q) => (q.table === 'notifications' ? { data: h.owed, error: null } : { data: [], error: null }));
        expect(await readWeekOwed(ORG, 10, new Set(['operation']))).toEqual([]);
        expect(await readWeekOwed(ORG, 10, new Set(['government:bill']))).toEqual([{ link: billLink(7), verb: 'Vote' }]);
    });

    it("VOTE is only an owed vote: an officer's certify and flag rows on an election or a motion are \"Action required\"", async () => {
        expect([...WEEK_OWED_VOTE_TYPES]).toEqual([...GOVERNMENT_VOTE_TYPES]);
        const row = (id: number, type: string, sourceId: string, link: string) => ({
            id, organization_id: ORG, user_id: 10, kind: 'action', resolved_at: null, created_at: `2026-11-20T00:0${id - 90}:00.000Z`,
            source: 'government', source_id: sourceId, type, link,
        });
        h.fake = {
            client: govWorld({
                noNotices: true,
                notifications: [
                    row(91, 'election_certify', `election:${E.open}`, electionLink(E.open)),
                    row(92, 'election_flag', `election:${E.open}`, electionLink(E.open)),
                    row(93, 'motion_flag', `motion:${M.owed}`, motionLink(M.owed)),
                    row(94, 'election_voting_open', `election:${E.open}`, electionLink(E.open)),
                ],
            }).supabase,
        };
        const answer = await read(GOV_VIEWERS.member, 'mine', ['owed']);
        expect(answer.owed).toEqual([
            { link: electionLink(E.open), verb: 'Action required' },
            { link: motionLink(M.owed), verb: 'Action required' },
            { link: electionLink(E.open), verb: 'Vote' },
        ]);
        h.owed = [
            { link: electionLink(7), source: 'government', type: 'election_certify' },
            { link: motionLink(9), source: 'government', type: 'motion_flag' },
        ];
        h.fake = recordingClient((q) => (q.table === 'notifications' ? { data: h.owed, error: null } : { data: [], error: null }));
        expect(await readWeekOwed(ORG, 10, new Set(['operation', 'event', 'government:election', 'government:bill', 'government:motion']))).toEqual([
            { link: electionLink(7), verb: 'Action required' },
            { link: motionLink(9), verb: 'Action required' },
        ]);
    });
});

// ── A booking and a loan link the hull's record, a run the run or its course ──────────────
import { bandBWorld, BANDB_VIEWERS, HULL, COURSE, RUN } from './fixtures/weekBandBWorld';
import { parseAcademyAddress } from '../lib/addressable';
import { readAcademyRun } from '../lib/db/academy/reads/runs';
import { courseReadableBy } from '../lib/db/academy/reads/courseGate';
import { permissionSatisfied } from '../lib/permissionImplications';

describe('booking, loan and run: every row links to its record of the scheme', () => {
    const read = async (viewer: unknown, scope: 'mine' | 'org', also: Array<'owed' | 'free'> = []) => runWeek({
        organizationId: ORG, viewer: viewer as never, scope, window: WINDOW, zoneSource: 'utc', kinds: ['booking', 'loan', 'run'], also,
        maps: await liveGateMaps(), nowMs: NOW,
    });

    it("a booking and a loan to their hull's record, a run to the run (where it opens) or its course; each passes the scheme, an id of its shape", async () => {
        h.fake = { client: bandBWorld().supabase };
        const seen: Record<string, number> = {};
        for (const viewer of [BANDB_VIEWERS.member, BANDB_VIEWERS.admin, BANDB_VIEWERS.sponsorProbation, BANDB_VIEWERS.dispatcher]) {
            for (const scope of ['mine', 'org'] as const) {
                for (const g of (await read(viewer, scope)).groups) {
                    for (const r of g.rows) {
                        seen[r.kind] = (seen[r.kind] ?? 0) + 1;
                        expect(isNotificationLink(r.link), r.link).toBe(true);
                        expect(WEEK_ID_SHAPES[r.kind as 'booking' | 'loan' | 'run'].test(r.id), r.id).toBe(true);
                        const address = parseAddress(r.link);
                        if (r.kind === 'run') {
                            expect(address.entity, r.link).toBeUndefined();
                            const record = parseAcademyAddress(new URLSearchParams(r.link.slice(1))).academyRecord;
                            // A learner's run of a course since archived: Learning, never the course (it answers them not-found).
                            if (r.status === 'Enrolled' && r.id === RUN.archived) expect(r.link).toBe('?view=academy&page=learning');
                            else if (r.status === 'Enrolled' || r.status === 'Open intake') expect(record, r.link).toEqual({ kind: 'course', id: COURSE.pub });
                            else if (r.status === 'Teaching') expect(record, r.link).toEqual({ kind: 'run', id: r.id });
                            else expect([{ kind: 'run', id: r.id }, { kind: 'course', id: COURSE.pub }, undefined], r.link).toContainEqual(record);
                            continue;
                        }
                        expect(address.entity?.kind, r.link).toBe(WEEK_KIND_SPECS[r.kind].entity);
                        expect(Object.values(HULL).map(String), r.link).toContain(address.entity?.id);
                    }
                }
            }
        }
        expect(seen.booking).toBeGreaterThan(5);
        expect(seen.loan).toBeGreaterThan(3);
        expect(seen.run).toBeGreaterThan(10);
    });

    it("every run row opens for its viewer: the run's record answers them, else the course page does, else the Runs page they hold", async () => {
        h.fake = { client: bandBWorld().supabase };
        const withPerm = (v: typeof BANDB_VIEWERS.admin, p: string) => ({ ...v, permissions: [...v.permissions, p] });
        const viewers = [
            BANDB_VIEWERS.member, BANDB_VIEWERS.admin, BANDB_VIEWERS.sponsorProbation, BANDB_VIEWERS.dispatcher,
            withPerm(BANDB_VIEWERS.admin, 'academy:manage'),
        ];
        const opened: Record<string, number> = {};
        for (const viewer of viewers) {
            const actor = { userId: viewer.id, permissions: viewer.permissions };
            for (const scope of ['mine', 'org'] as const) {
                for (const r of (await read(viewer, scope)).groups.filter((g) => g.kind === 'run').flatMap((g) => g.rows)) {
                    const record = parseAcademyAddress(new URLSearchParams(r.link.slice(1))).academyRecord;
                    if (record?.kind === 'run') {
                        expect(await readAcademyRun(ORG, actor, record.id, { after: null }), `${viewer.id} ${r.link}`).not.toBeNull();
                        opened.run = (opened.run ?? 0) + 1;
                    } else if (record?.kind === 'course') {
                        expect(await courseReadableBy(ORG, actor, record.id), `${viewer.id} ${r.link}`).toBe(true);
                        opened.course = (opened.course ?? 0) + 1;
                    } else if (r.link === '?view=academy&page=learning') {
                        // A learner's own run whose course does not open for them (archived, or back in draft): their Learning.
                        expect(r.mine, `${viewer.id} ${r.id}`).toBe(true);
                        expect(permissionSatisfied(viewer.permissions, 'academy:view'), `${viewer.id} ${r.link}`).toBe(true);
                        opened.learning = (opened.learning ?? 0) + 1;
                    } else {
                        expect(r.link, `${viewer.id}`).toBe('?view=academy&page=runs');
                        expect(permissionSatisfied(viewer.permissions, 'academy:instruct'), `${viewer.id} ${r.link}`).toBe(true);
                        opened.page = (opened.page ?? 0) + 1;
                    }
                }
            }
        }
        // Each way is taken: a holder's and a manager's run, a learner's, an intake's and a non-holder's course, a draft course's
        // page, an archived course's run to its learner's Learning.
        expect(opened.run).toBeGreaterThan(8);
        expect(opened.course).toBeGreaterThan(8);
        expect(opened.page).toBeGreaterThan(0);
        expect(opened.learning).toBeGreaterThan(0);
    });

    it("the owed tag carries an owed row on a hull's record while booking or loan is read, matching a week row by the hull it names", async () => {
        const world = bandBWorld();
        world.tables.notifications = [
            { organization_id: ORG, user_id: 10, kind: 'action', resolved_at: null, created_at: '2026-11-20T00:00:00.000Z', link: `?view=fleet&hull=${HULL.albatross}`, source: 'fleet', type: 'booking_request' },
            { organization_id: ORG, user_id: 10, kind: 'action', resolved_at: null, created_at: '2026-11-20T00:01:00.000Z', link: `?view=academy&run=${RUN.intake}`, source: 'academy', type: 'rsvp' },
        ];
        world.tables.member_profiles = [];
        h.fake = { client: world.supabase };
        const answer = await read(BANDB_VIEWERS.member, 'mine', ['owed']);
        expect(answer.owed).toEqual([{ link: `?view=fleet&hull=${HULL.albatross}`, verb: 'Action required' }]);
        const rows = answer.groups.flatMap((g) => g.rows);
        expect(rows.filter((r) => parseAddress(r.link).entity?.id === String(HULL.albatross)).map((r) => r.kind)).toContain('booking');
    });
});

// ── An interview links Recruitment › Interviews or the member's Requests, onboarding the member's record or the Onboarding page,
// a milestone its contract ─────────────────────────────────────────────────────────────────────────────────
import { TR } from './fixtures/weekBandBWorld';
import { parsePeopleOpsAddress, parseMarketplaceAddress } from '../lib/addressable';
import { PEOPLE_OPS_NAV } from '../lib/moduleNav';
import { recordLinkOpens } from '../components/views/search/recordOpens';
import type { ViewGateContext } from '../lib/navManifest';

describe('interview, onboarding and milestone: every row links to its record or page of the scheme', () => {
    const read = async (viewer: unknown, scope: 'mine' | 'org', also: Array<'owed' | 'free'> = []) => runWeek({
        organizationId: ORG, viewer: viewer as never, scope, window: WINDOW, zoneSource: 'utc', kinds: ['interview', 'onboarding', 'milestone'], also,
        maps: await liveGateMaps(), nowMs: NOW,
    });

    it('each row passes the scheme with an id of its shape and opens where.10 to.12 say', async () => {
        h.fake = { client: bandBWorld().supabase };
        const seen: Record<string, number> = {};
        for (const viewer of [BANDB_VIEWERS.member, BANDB_VIEWERS.admin, BANDB_VIEWERS.sponsorProbation, BANDB_VIEWERS.dispatcher, BANDB_VIEWERS.recruiter]) {
            for (const scope of ['mine', 'org'] as const) {
                for (const g of (await read(viewer, scope)).groups) {
                    for (const r of g.rows) {
                        seen[`${r.kind}:${scope}`] = (seen[`${r.kind}:${scope}`] ?? 0) + 1;
                        expect(isNotificationLink(r.link), r.link).toBe(true);
                        expect(WEEK_ID_SHAPES[r.kind as 'interview' | 'onboarding' | 'milestone'].test(r.id), r.id).toBe(true);
                        const address = parseAddress(r.link);
                        const params = new URLSearchParams(r.link.slice(1));
                        if (r.kind === 'interview') {
                            expect(address.entity, r.link).toBeUndefined();
                            if (r.title === 'Your interview') expect(address).toMatchObject({ view: 'me', tab: 'requests' });
                            else if (r.link === '?view=people-ops') expect(address, r.link).toMatchObject({ view: 'people-ops' });
                            else expect(parsePeopleOpsAddress(params), r.link).toEqual({ peopleOpsPage: 'recruitment', peopleOpsTab: 'interviews' });
                        } else if (r.kind === 'onboarding' && scope === 'mine') {
                            expect(address.entity, r.link).toEqual({ kind: WEEK_KIND_SPECS.onboarding.entity, id: expect.stringMatching(/^[1-9][0-9]*$/) });
                        } else if (r.kind === 'onboarding') {
                            expect(address.entity, r.link).toBeUndefined();
                            expect(parsePeopleOpsAddress(params).peopleOpsPage, r.link).toBe('onboarding');
                        } else {
                            expect(address.entity, r.link).toBeUndefined();
                            expect(parseMarketplaceAddress(params).marketplaceRecord, r.link).toEqual({ kind: 'contract', id: expect.stringMatching(/^0c7c7c7c-/) });
                        }
                    }
                }
            }
        }
        for (const k of ['interview:mine', 'interview:org', 'onboarding:mine', 'onboarding:org', 'milestone:mine', 'milestone:org']) expect(seen[k] ?? 0, k).toBeGreaterThan(1);
    });

    it("a seat's row never names a page shut to its viewer: Recruitment › Interviews where its own gate opens (PEOPLE_OPS_NAV), else People Ops", async () => {
        h.fake = { client: bandBWorld().supabase };
        const recruitment = PEOPLE_OPS_NAV.sections.find((s) => s.key === 'recruitment');
        const interviewsGate = recruitment?.pages.find((p) => p.key === 'interviews')?.gate;
        if (!interviewsGate) throw new Error('Recruitment › Interviews has no gate');
        const withPerm = (v: typeof BANDB_VIEWERS.member, p: string) => ({ ...v, permissions: [...v.permissions, p] });
        const viewers = [
            BANDB_VIEWERS.member, BANDB_VIEWERS.admin, BANDB_VIEWERS.sponsorProbation, BANDB_VIEWERS.dispatcher, BANDB_VIEWERS.recruiter,
            withPerm(BANDB_VIEWERS.member, 'hr:recruiter'), withPerm(BANDB_VIEWERS.member, 'hr:admin'), withPerm(BANDB_VIEWERS.sponsorProbation, 'hr:view'),
        ];
        const took: Record<string, number> = {};
        for (const viewer of viewers) {
            const ctx = {
                hasPermission: (p: string) => permissionSatisfied(viewer.permissions, p), isClient: false,
                features: { hr: { enabled: true }, academy: { enabled: true }, fleet: { enabled: true }, marketplace: { enabled: true } }, governmentsEnabled: false,
            } as unknown as ViewGateContext;
            const people = { selfId: viewer.id, onDirectory: () => true };
            for (const scope of ['mine', 'org'] as const) {
                for (const r of (await read(viewer, scope)).groups.filter((g) => g.kind === 'interview').flatMap((g) => g.rows)) {
                    if (r.title === 'Your interview') continue;
                    if (r.link === '?view=people-ops') {
                        // The landing for a panellist who is no caseworker; the page that lists interviews is shut to them.
                        expect(interviewsGate(ctx), `${viewer.id} ${r.id}`).toBe(false);
                        took.landing = (took.landing ?? 0) + 1;
                    } else {
                        expect(r.link).toBe('?view=people-ops&page=recruitment&tab=interviews');
                        // Drawn as a link only where the page it names opens too.
                        if (recordLinkOpens(r.link, ctx, people)) expect(interviewsGate(ctx), `${viewer.id} ${r.id}`).toBe(true);
                        expect(permissionSatisfied(viewer.permissions, 'hr:recruiter') || permissionSatisfied(viewer.permissions, 'hr:admin'), `${viewer.id} ${r.id}`).toBe(true);
                        took.page = (took.page ?? 0) + 1;
                    }
                }
            }
        }
        // Both ways are taken: a plain panellist's seat (10 on IV.panel, 16 leading IV.lead) and a caseworker's (a seat, the org).
        expect(took.landing).toBeGreaterThan(1);
        expect(took.page).toBeGreaterThan(1);
    });

    it("the owed tag carries a sponsor's owed row on a member's record while onboarding is read, matching the review by the member it names", async () => {
        const world = bandBWorld();
        world.tables.notifications = [
            { organization_id: ORG, user_id: 16, kind: 'action', resolved_at: null, created_at: '2026-11-20T00:00:00.000Z', link: '?view=member-record&member=20', source: 'hr', type: 'onboarding_sponsor' },
            { organization_id: ORG, user_id: 16, kind: 'action', resolved_at: null, created_at: '2026-11-20T00:01:00.000Z', link: '?view=people-ops&page=recruitment&tab=interviews', source: 'hr', type: 'interview' },
        ];
        world.tables.member_profiles = [];
        h.fake = { client: world.supabase };
        const answer = await read(BANDB_VIEWERS.sponsorProbation, 'mine', ['owed']);
        expect(answer.owed).toEqual([{ link: '?view=member-record&member=20', verb: 'Action required' }]);
        const rows = answer.groups.flatMap((g) => g.rows);
        expect(rows.filter((r) => parseAddress(r.link).entity?.id === '20').map((r) => r.id)).toEqual([TR.sponsored]);
    });
});
