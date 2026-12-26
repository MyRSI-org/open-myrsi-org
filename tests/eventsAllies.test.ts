// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Events EA: "From allies". Only an org holding joint operations with ours BOTH ways (granted ∩ received) is read; a
// withheld org, a suspended host and a host with Operations or Alliances off are not; only its upcoming, uncancelled "Allies
// too" events; each row exactly { orgName, title, startsAt, placeLabel }. A failed read is null, never []; Alliances off in
// our org is no section at all. Posting "Allies too" needs a partner both ways.
//
// Mutation-proved: the intersection made a union (ONE_WAY's row appears: red); the withheld filter dropped (WITHHELD's row
// appears: red); the suspended / module check dropped (SUSPENDED's and OPS_OFF's rows appear: red); a row spread from the
// database row (extra keys: red).
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/eventsDb')).supabaseServerMock());
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/eventsWorld')).notificationsMock());
vi.mock('../lib/db/notificationRooms', async () => (await import('./fixtures/eventsWorld')).roomsMock());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/eventsWorld')).holdersMock());
vi.mock('../lib/db/alliances/terms', async () => (await import('./fixtures/eventsWorld')).termsMock());
vi.mock('../lib/db/alliances/reads/partners', async () => (await import('./fixtures/eventsWorld')).partnersMock());

const W = await import('./fixtures/eventsWorld');
const { ORG, ALLY, ONE_WAY, WITHHELD, SUSPENDED, OPS_OFF, M, rec, db, eventRow, resetWorld, viewer, future } = W;
const { readAlliedEvents } = await import('../lib/db/eventAllies');
const { listEvents, postEvent } = await import('../lib/db/events');

const hostRow = (id: string, name: string, over: Record<string, unknown> = {}) => ({ id, name, features: {}, suspended_at: null, ...over });

beforeEach(() => {
    resetWorld();
    db.tables.organizations.push(
        hostRow(ALLY, 'Ally Org'), hostRow(ONE_WAY, 'One Way'), hostRow(WITHHELD, 'Withheld'),
        hostRow(SUSPENDED, 'Suspended', { suspended_at: '2026-01-01T00:00:00.000Z' }),
        hostRow(OPS_OFF, 'Ops Off', { features: { operations: { enabled: false } } }),
    );
    rec.granted = [ALLY, ONE_WAY, WITHHELD, SUSPENDED, OPS_OFF];
    rec.received = [ALLY, WITHHELD, SUSPENDED, OPS_OFF];
    rec.withheld = new Set([WITHHELD]);
    const allies = (org: string, title: string, over: Record<string, unknown> = {}) =>
        eventRow({ organization_id: org, audience: 'allies', title, place_label: 'Lorville', ...over });
    db.tables.org_events.push(
        allies(ALLY, 'Ally race', { starts_at: future(5) }),
        allies(ALLY, 'Ally org only', { audience: 'org' }),
        allies(ALLY, 'Ally cancelled', { cancelled_at: future(-2) }),
        allies(ALLY, 'Ally past', { starts_at: future(-3) }),
        allies(ALLY, 'Ally unit', { audience: 'unit', unit_id: 1 }),
        allies(ONE_WAY, 'One way race'),
        allies(WITHHELD, 'Withheld race'),
        allies(SUSPENDED, 'Suspended race'),
        allies(OPS_OFF, 'Ops off race'),
    );
});

describe('who an ally is: joint operations both ways, not withheld, a live host', () => {
    it('only the both-ways, unwithheld, live host\'s upcoming "Allies too" event, with exactly four keys', async () => {
        const rows = await readAlliedEvents(ORG, viewer(M.none));
        expect(rows).toHaveLength(1);
        expect(Object.keys(rows![0]).sort()).toEqual(['orgName', 'placeLabel', 'startsAt', 'title']);
        expect(rows![0]).toMatchObject({ orgName: 'Ally Org', title: 'Ally race', placeLabel: 'Lorville' });
    });

    it('a term held one way only reaches nobody', async () => {
        rec.granted = [ONE_WAY];
        rec.received = [];
        expect(await readAlliedEvents(ORG, viewer(M.none))).toEqual([]);
        rec.granted = [];
        rec.received = [ONE_WAY];
        expect(await readAlliedEvents(ORG, viewer(M.none))).toEqual([]);
    });

    it('a withheld read that fails withholds everything: null, never a confident list', async () => {
        rec.withheldThrows = true;
        expect(await readAlliedEvents(ORG, viewer(M.none))).toBeNull();
    });

    it('a failed events read is null, never []', async () => {
        db.faults.add('org_events:select');
        expect(await readAlliedEvents(ORG, viewer(M.none))).toBeNull();
    });

    it('Alliances off in our org: no section at all (undefined), and the list carries no allied key', async () => {
        db.tables.organizations[0].features = { alliances: { enabled: false } };
        expect(await readAlliedEvents(ORG, viewer(M.none))).toBeUndefined();
        expect('allied' in (await listEvents(ORG, viewer(M.none)))).toBe(false);
    });

    it('the list carries it beside the first upcoming page only', async () => {
        expect((await listEvents(ORG, viewer(M.none))).allied).toHaveLength(1);
        expect('allied' in (await listEvents(ORG, viewer(M.none), { filter: 'past' }))).toBe(false);
    });

    it('nothing of an ally reaches our own list: the allied rows never carry an id, a poster or an answer', async () => {
        const list = await listEvents(ORG, viewer(M.none));
        expect(list.rows.map((r) => r.title)).not.toContain('Ally race');
        expect(JSON.stringify(list.allied)).not.toMatch(/"id"|postedBy|myAnswer|going/);
    });
});

describe('posting "Allies too"', () => {
    const post = () => postEvent(ORG, viewer(M.top, 'operations:view', 'operations:create'), {
        title: 'Joint race', startsAt: future(24), placeLabel: 'Daymar', audience: 'allies',
    });

    it('needs a partner both ways: refused in words with none', async () => {
        rec.granted = [ONE_WAY];
        rec.received = [];
        await expect(post()).rejects.toMatchObject({ httpStatus: 400, clientCode: 'EVENT_NO_ALLIES' });
    });

    it('is posted with one', async () => {
        await expect(post()).resolves.toMatchObject({ event: { audience: 'allies' } });
    });

    // Sweep (eb-events review-boundary 3): the form hides "Allies too" with Alliances off or every partner withheld from the
    // poster; the server refuses the same, so a hand-made post cannot reach allies the poster was never offered.
    it('Alliances off in our org: refused in words, nothing written', async () => {
        db.tables.organizations[0].features = { alliances: { enabled: false } };
        const before = db.tables.org_events.length;
        await expect(post()).rejects.toMatchObject({ httpStatus: 400, clientCode: 'EVENT_NO_ALLIES' });
        expect(db.tables.org_events).toHaveLength(before);
    });

    it('every partner both ways withheld from the poster: refused in words', async () => {
        rec.withheld = new Set([ALLY, WITHHELD, SUSPENDED, OPS_OFF]);
        await expect(post()).rejects.toMatchObject({ httpStatus: 400, clientCode: 'EVENT_NO_ALLIES' });
        rec.withheld = new Set([WITHHELD, SUSPENDED, OPS_OFF]);
        await expect(post()).resolves.toMatchObject({ event: { audience: 'allies' } });
    });

    it('a withheld read that fails refuses the post (never let through on could not tell)', async () => {
        rec.withheldThrows = true;
        const before = db.tables.org_events.length;
        await expect(post()).rejects.toThrow();
        expect(db.tables.org_events).toHaveLength(before);
    });
});
