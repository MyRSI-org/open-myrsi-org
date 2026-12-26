// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FakeDb, Row } from './fixtures/placesFakeDb';

// =============================================================================
// Academy course covers and Quartermaster catalog pictures are private media, through the REAL handlers and writers over
// the row store (tests/fixtures/placesFakeDb.ts) and a private-bucket stub.
//   - SAVE: the kit's signed upload address of OUR folder is stored as its key; another folder of ours (a wiki page's picture),
//     another org's private object, or anything sanitizeImageUrl refuses is stored as no picture; an https image and the public
//     address of an upload made before the move are kept as sent.
//   - READ (behind the gate): our key goes out as a signed address of the private bucket, never as a bare key; a key of another
//     folder reads as no picture and is never signed; an address passes through unsigned.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as FakeDb, signed: [] as Array<{ bucket: string; key: string; ttl: number }> }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFakeDb } = await import('./fixtures/placesFakeDb');
    h.db = makeFakeDb();
    const storage = {
        from: (bucket: string) => ({
            createSignedUrls: async (keys: string[], ttl: number) => ({
                data: keys.map((key) => { h.signed.push({ bucket, key, ttl }); return { path: key, signedUrl: `https://store.test/sign/${bucket}/${key}?t=1`, error: null }; }),
                error: null,
            }),
        }),
    };
    return {
        supabase: new Proxy({}, { get: (_t, p) => (p === 'storage' ? storage : (h.db.client as Record<string | symbol, unknown>)[p]) }),
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/db/structureMeets.js', () => ({ clientRoleIdOf: async () => 1 }));
vi.mock('../lib/db/academy/signal.js', () => ({ signalAcademy: () => undefined }));

const { quartermasterActions } = await import('../api/actions/quartermaster');
const academy = await import('../lib/db/academy');
const { SCALAR_MEDIA_SIGNED_URL_TTL_SECONDS } = await import('../lib/orgMediaScalar');

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const QM_KEY = `org/${ORG}/quartermaster/aaaaaaaa-0000-4000-8000-000000000001.webp`;
const ACADEMY_KEY = `org/${ORG}/academy/aaaaaaaa-0000-4000-8000-000000000002.webp`;
const WIKI_KEY = `org/${ORG}/wiki/aaaaaaaa-0000-4000-8000-000000000003.webp`;
const signedUpload = (key: string) => `https://proj.supabase.co/storage/v1/object/sign/org-media/${key}?token=upload`;
const LEGACY = `https://proj.supabase.co/storage/v1/object/public/org-public-media/org/${ORG}/quartermaster/bbbbbbbb-0000-4000-8000-000000000001.webp`;
const EXTERNAL = 'https://images.example/hull.png';

const seed = (table: string, rows: Row[]) => { h.db.tables[table] = rows; };
const act = (name: string, payload: Record<string, unknown>) =>
    (quartermasterActions as Record<string, (p: never) => Promise<unknown>>)[name]({ organizationId: ORG, ...payload } as never);
const stored = (id: unknown) => h.db.tables.quartermaster_catalog.find((r) => r.id === id)?.thumbnail_url;

beforeEach(() => {
    h.db.reset();
    h.signed = [];
    seed('quartermaster_catalog', []);
    seed('quartermaster_locations', [{ id: 1, organization_id: ORG, name: 'Area18', archived_at: null }]);
});

describe('a catalog picture is stored as its key, and only ours of its own folder', () => {
    it('the signed upload address of our quartermaster folder is stored as the key and answered signed, never as the key', async () => {
        const item = await act('qm:create_catalog_item', { name: 'Hull plate', category: 'component', thumbnailUrl: signedUpload(QM_KEY) }) as { id: number; thumbnailUrl: string };
        expect(stored(item.id)).toBe(QM_KEY);
        expect(item.thumbnailUrl).toBe(`https://store.test/sign/org-media/${QM_KEY}?t=1`);
        expect(h.signed).toEqual([{ bucket: 'org-media', key: QM_KEY, ttl: SCALAR_MEDIA_SIGNED_URL_TTL_SECONDS }]);
    });

    it("a picture of another folder of ours (a wiki page's), another org's object, or a bare key not ours is stored as no picture", async () => {
        const theirs = `org/${OTHER}/quartermaster/aaaaaaaa-0000-4000-8000-000000000009.webp`;
        for (const sent of [signedUpload(WIKI_KEY), WIKI_KEY, signedUpload(theirs), theirs, `org/${ORG}/quartermaster/deeper/x.webp`]) {
            const item = await act('qm:create_catalog_item', { name: 'Hull plate', category: 'component', thumbnailUrl: sent }) as { id: number; thumbnailUrl: unknown };
            expect(stored(item.id), sent).toBeNull();
            expect(item.thumbnailUrl, sent).toBeNull();
        }
        expect(h.signed).toEqual([]);
    });

    it('an https image and an upload made before the move (its public address) are kept as sent, and read back unsigned', async () => {
        const a = await act('qm:create_catalog_item', { name: 'A', category: 'component', thumbnailUrl: EXTERNAL }) as { id: number; thumbnailUrl: string };
        const b = await act('qm:create_catalog_item', { name: 'B', category: 'component', thumbnailUrl: LEGACY }) as { id: number; thumbnailUrl: string };
        expect([stored(a.id), stored(b.id)]).toEqual([EXTERNAL, LEGACY]);
        expect([a.thumbnailUrl, b.thumbnailUrl]).toEqual([EXTERNAL, LEGACY]);
        expect(h.signed).toEqual([]);
    });

    it('an edit stores the key the same way; clearing stores nothing', async () => {
        seed('quartermaster_catalog', [{ id: 600, organization_id: ORG, source: 'custom', name: 'Hull plate', category: 'component', thumbnail_url: null }]);
        await act('qm:update_catalog_item', { catalogId: 600, thumbnailUrl: signedUpload(QM_KEY) });
        expect(stored(600)).toBe(QM_KEY);
        await act('qm:update_catalog_item', { catalogId: 600, thumbnailUrl: signedUpload(WIKI_KEY) });
        expect(stored(600)).toBeNull();
    });
});

describe('a catalog picture is read signed, behind the gate', () => {
    it('the catalogue and the stock list sign our key; another folder reads as no picture; an address passes', async () => {
        seed('quartermaster_catalog', [
            { id: 1, organization_id: ORG, source: 'custom', name: 'Ours', category: 'component', thumbnail_url: QM_KEY, attributes: {} },
            { id: 2, organization_id: ORG, source: 'custom', name: 'Smuggled', category: 'component', thumbnail_url: WIKI_KEY, attributes: {} },
            { id: 3, organization_id: ORG, source: 'custom', name: 'Older', category: 'component', thumbnail_url: LEGACY, attributes: {} },
        ]);
        const list = await act('qm:list_catalog', {}) as Array<{ id: number; thumbnailUrl: string | null }>;
        const byId = new Map(list.map((c) => [c.id, c.thumbnailUrl]));
        expect(byId.get(1)).toBe(`https://store.test/sign/org-media/${QM_KEY}?t=1`);
        expect(byId.get(2)).toBeNull();
        expect(byId.get(3)).toBe(LEGACY);
        expect(h.signed.map((s) => s.key)).toEqual([QM_KEY]);

        h.signed = [];
        seed('quartermaster_inventory', [
            { id: 80, organization_id: ORG, catalog_id: 1, custom_name: null, location_id: 1, is_archived: false, condition: 'good', created_at: '2026-12-01T00:00:00.000Z' },
            { id: 81, organization_id: ORG, catalog_id: 2, custom_name: null, location_id: 1, is_archived: false, condition: 'good', created_at: '2026-12-02T00:00:00.000Z' },
        ]);
        seed('v_qm_inventory_with_qty', [
            { id: 80, organization_id: ORG, quantity_on_hand: 1, quantity_on_issue: 0, quantity_held: 0 },
            { id: 81, organization_id: ORG, quantity_on_hand: 1, quantity_on_issue: 0, quantity_held: 0 },
        ]);
        const stock = await act('qm:list_inventory', {}) as Array<{ id: number; catalog?: { thumbnailUrl: string | null } }>;
        const pic = new Map(stock.map((i) => [i.id, i.catalog?.thumbnailUrl]));
        expect(pic.get(80)).toBe(`https://store.test/sign/org-media/${QM_KEY}?t=1`);
        expect(pic.get(81)).toBeNull();
        expect(h.signed.map((s) => s.key)).toEqual([QM_KEY]);
    });
});

describe('an Academy course cover, the same way', () => {
    it('stored as the key of our academy folder only, and answered signed', async () => {
        seed('academy_courses', []);
        seed('academy_course_instructors', []);
        const course = await academy.createCourse(ORG, 7, { title: 'Flight school', imageUrl: signedUpload(ACADEMY_KEY) });
        expect(h.db.tables.academy_courses[0].image_url).toBe(ACADEMY_KEY);
        expect(course.imageUrl).toBe(`https://store.test/sign/org-media/${ACADEMY_KEY}?t=1`);
        const other = await academy.createCourse(ORG, 7, { title: 'Ground school', imageUrl: signedUpload(QM_KEY) });
        expect(h.db.tables.academy_courses[1].image_url).toBeNull();
        expect(other.imageUrl).toBeNull();
    });
});
