// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The page's own rule, answered as a fact. A unit's event reaches that unit, the units under it, its poster and
// operations:manage; an org event every member; another org's event and a made-up id nobody. It must answer exactly as the page
// does (readEventDetail), so a triager is shown an event's picture only when their own page of it would open.
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/eventsDb')).supabaseServerMock());
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/eventsWorld')).notificationsMock());
vi.mock('../lib/db/notificationRooms', async () => (await import('./fixtures/eventsWorld')).roomsMock());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/eventsWorld')).holdersMock());
vi.mock('../lib/db/alliances/terms', async () => (await import('./fixtures/eventsWorld')).termsMock());
vi.mock('../lib/db/alliances/reads/partners', async () => (await import('./fixtures/eventsWorld')).partnersMock());

const { ORG, U, M, eventRow, resetWorld, viewer, manager } = await import('./fixtures/eventsWorld');
const { eventReadableBy, readEventDetail } = await import('../lib/db/events');

const E = {
    org: eventRow({ title: 'Org night' }),
    a: eventRow({ title: 'Unit A', audience: 'unit', unit_id: U.a }),
    b: eventRow({ title: 'Unit B', audience: 'unit', unit_id: U.b }),
    mineInB: eventRow({ title: 'Posted by A into B', audience: 'unit', unit_id: U.b, posted_by: M.a }),
    otherOrg: eventRow({ title: 'Theirs', organization_id: 'b0000000-0000-4000-8000-00000000000b' }),
};

beforeEach(() => {
    resetWorld({ org_events: Object.values(E).map((e) => ({ ...e })) });
});

describe('eventReadableBy: the page\'s own rule', () => {
    it('a unit\'s event: its unit and the units under it, its poster and operations:manage; never a sibling unit', async () => {
        expect(await eventReadableBy(ORG, viewer(M.a), E.a.id)).toBe(true);
        expect(await eventReadableBy(ORG, viewer(M.aa), E.a.id)).toBe(true);
        expect(await eventReadableBy(ORG, viewer(M.b), E.a.id)).toBe(false);
        expect(await eventReadableBy(ORG, viewer(M.top), E.a.id)).toBe(false);
        expect(await eventReadableBy(ORG, viewer(M.a), E.mineInB.id)).toBe(true);
        expect(await eventReadableBy(ORG, manager(), E.b.id)).toBe(true);
    });
    it('an org event every member; another org\'s and a made-up id nobody, operations:manage included', async () => {
        expect(await eventReadableBy(ORG, viewer(M.none), E.org.id)).toBe(true);
        expect(await eventReadableBy(ORG, manager(), E.otherOrg.id)).toBe(false);
        expect(await eventReadableBy(ORG, manager(), '12345678-1234-4234-8234-123456789012')).toBe(false);
        expect(await eventReadableBy(ORG, manager(), 'not-an-id')).toBe(false);
    });
    it('answers as the page opens, for every member and event', async () => {
        for (const who of [M.top, M.a, M.b, M.aa, M.none]) {
            for (const ev of Object.values(E)) {
                const page = (await readEventDetail(ORG, viewer(who), ev.id)) !== null;
                expect(await eventReadableBy(ORG, viewer(who), ev.id), `${who} ${String(ev.title)}`).toBe(page);
            }
        }
    });
    it('is org-scoped: without an org it refuses', async () => {
        await expect(eventReadableBy('', viewer(M.a), E.a.id)).rejects.toThrow(/organizationId is required/);
    });
});
