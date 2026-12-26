// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Events EA: the open days on the org's own page. Exactly title, startsAt and placeLabel; an event with the switch on,
// upcoming, not cancelled; never a unit's event, never a patch day, never another org's; nothing while the org's Operations
// is off; a failed read drops the section ([]), never the page. The switch needs admin:config:branding and is refused on a
// unit's event; a write to a public event drops the page's cache.
//
// Mutation-proved: the `audience <> 'unit'` filter dropped (the unit row shows: red); the `kind = 'event'` filter dropped
// (the patch day shows: red); the Operations check dropped (rows with it off: red); a row spread from the database (extra
// keys: red); dropPublicPage not called on post (the cached page survives: red).
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/eventsDb')).supabaseServerMock());
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/eventsWorld')).notificationsMock());
vi.mock('../lib/db/notificationRooms', async () => (await import('./fixtures/eventsWorld')).roomsMock());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/eventsWorld')).holdersMock());
vi.mock('../lib/db/alliances/terms', async () => (await import('./fixtures/eventsWorld')).termsMock());
vi.mock('../lib/db/alliances/reads/partners', async () => (await import('./fixtures/eventsWorld')).partnersMock());

const { ORG, U, M, db, eventRow, resetWorld, viewer, future } = await import('./fixtures/eventsWorld');
const { getPublicEventsForOrg } = await import('../lib/db/eventsPublic');
const { postEvent, updateEvent } = await import('../lib/db/events');
const { cache } = await import('../lib/cache');
const { publicPageCacheKey, publicPageGeneration } = await import('../lib/db/publicCaches');
const { updateOrgFeatures } = await import('../lib/db/organizations');
const { invalidateFeatureCache } = await import('../lib/db/common');

beforeEach(() => {
    resetWorld();
    const pub = (title: string, over: Record<string, unknown> = {}) => eventRow({ title, on_public_page: true, ...over });
    db.tables.org_events.push(
        pub('Open day', { starts_at: future(30), place_label: 'Area18' }),
        pub('Unit open day', { audience: 'unit', unit_id: U.a }),
        pub('Patch', { kind: 'patch_day', patch_label: 'Alpha 4.2', offer_state: 'taken' }),
        pub('Cancelled open day', { cancelled_at: future(-1) }),
        pub('Past open day', { starts_at: future(-5) }),
        eventRow({ title: 'Members only' }),
        pub('Elsewhere', { organization_id: '99999999-9999-4999-8999-999999999999' }),
    );
});

describe("the door's rows", () => {
    it('exactly the upcoming public event, with exactly title, startsAt and placeLabel', async () => {
        const rows = await getPublicEventsForOrg(ORG);
        expect(rows).toHaveLength(1);
        expect(Object.keys(rows[0]).sort()).toEqual(['placeLabel', 'startsAt', 'title']);
        expect(rows[0]).toMatchObject({ title: 'Open day', placeLabel: 'Area18' });
    });

    it('the read itself selects only those three columns', async () => {
        await getPublicEventsForOrg(ORG);
        const read = db.calls.find((c) => c.table === 'org_events');
        expect(read?.columns).toBe('title, starts_at, place_label');
    });

    it('nothing while Operations is off', async () => {
        db.tables.organizations[0].features = { operations: { enabled: false } };
        expect(await getPublicEventsForOrg(ORG)).toEqual([]);
    });

    it('a failed read drops the section, never throws', async () => {
        db.faults.add('org_events:select');
        await expect(getPublicEventsForOrg(ORG)).resolves.toEqual([]);
    });
});

describe('the switch', () => {
    const poster = (...extra: string[]) => viewer(M.top, 'operations:view', 'operations:create', ...extra);
    const input = (over: Record<string, unknown> = {}) => ({ title: 'Open day 2', startsAt: future(72), placeLabel: 'Area18', audience: 'org', onPublicPage: true, ...over });

    it('needs admin:config:branding; refused without, and nothing is written', async () => {
        const before = db.tables.org_events.length;
        await expect(postEvent(ORG, poster(), input())).rejects.toMatchObject({ httpStatus: 403 });
        expect(db.tables.org_events).toHaveLength(before);
    });

    it("a unit's event can never be public", async () => {
        await expect(postEvent(ORG, poster('admin:config:branding'), input({ audience: 'unit', unitId: U.a }))).rejects.toMatchObject({ httpStatus: 400, clientCode: 'EVENT_UNIT_PUBLIC' });
    });

    it('a public post drops the cached page; so does turning it off later', async () => {
        cache.set(publicPageCacheKey(ORG), { stale: true }, 60_000);
        const { event } = await postEvent(ORG, poster('admin:config:branding'), input());
        expect(cache.get(publicPageCacheKey(ORG))).toBeFalsy();
        expect((await getPublicEventsForOrg(ORG)).map((r) => r.title)).toContain('Open day 2');
        cache.set(publicPageCacheKey(ORG), { stale: true }, 60_000);
        await updateEvent(ORG, poster('admin:config:branding'), { eventId: event.id, onPublicPage: false });
        expect(cache.get(publicPageCacheKey(ORG))).toBeFalsy();
        expect((await getPublicEventsForOrg(ORG)).map((r) => r.title)).not.toContain('Open day 2');
    });
});

describe('Operations off', () => {
    it('the save that turns Operations off drops the cached page at once; one that leaves it on keeps it', async () => {
        db.tables.organizations[0].features = { operations: { enabled: true } };
        invalidateFeatureCache(ORG);
        cache.set(publicPageCacheKey(ORG), { events: [{ title: 'Open day' }] }, 60_000);
        await updateOrgFeatures({ operations: { enabled: true } }, ORG, M.manager);
        expect(cache.get(publicPageCacheKey(ORG))).toBeTruthy();
        await updateOrgFeatures({ operations: { enabled: false } }, ORG, M.manager);
        expect(cache.get(publicPageCacheKey(ORG))).toBeFalsy();
    });

    it('The Operations-off save and a public post each move the page generation, so a build already running is not cached', async () => {
        db.tables.organizations[0].features = { operations: { enabled: true } };
        invalidateFeatureCache(ORG);
        const before = publicPageGeneration();
        await postEvent(ORG, viewer(M.top, 'operations:view', 'operations:create', 'admin:config:branding'), { title: 'Open day 3', startsAt: future(72), placeLabel: 'Area18', audience: 'org', onPublicPage: true });
        const afterPost = publicPageGeneration();
        expect(afterPost).toBeGreaterThan(before);
        await updateOrgFeatures({ operations: { enabled: false } }, ORG, M.manager);
        expect(publicPageGeneration()).toBeGreaterThan(afterPost);
    });
});
