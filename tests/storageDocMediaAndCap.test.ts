// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import sharpReal from 'sharp';

// =============================================================================
// Security stage 3, LOW 9 and LOW 10 (lib/orgMediaDocs.ts, lib/storage.ts), over the private bucket fake (tests/fixtures/supportDb).
//   - LOW 9: an own-org key of a folder no document uploads to (a member's support picture above all) written into a page body is
//     dropped on save and never signed for the page's readers; the doc folders (wiki, government, legislation) still are.
//   - LOW 10: the org media cap is settled after the write: an upload that a racing one left over the cap is taken back and refused.
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/supportDb')).supabaseServerMock());

const { resetSupportWorld, seedObject, world, ORG } = await import('./fixtures/supportDb');
const { uploadOrgMedia, getOrgStorageBytes, MAX_ORG_STORAGE_BYTES, ORG_STORAGE_FULL_WORDS } = await import('../lib/storage');
const { signDocMediaForClient, normalizeDocMediaForStorage, sanitizeDocKeepingOwnMedia } = await import('../lib/orgMediaDocs');
const { signWikiPageMedia } = await import('../lib/db/wiki');
const { supabase } = await import('../lib/supabaseServer.js');

// A listing that fails while the object's write and its removal still answer (the settle read alone down).
const fixtureFrom = supabase.storage.from.bind(supabase.storage);
let listsFail = false;
vi.spyOn(supabase.storage, 'from').mockImplementation(((bucket: string) => {
    const b = fixtureFrom(bucket);
    return listsFail ? { ...b, list: async () => ({ data: null, error: { message: 'down', statusCode: '500' } }) } : b;
}) as typeof supabase.storage.from);

const doc = (srcs: string[]) => ({ type: 'doc', content: srcs.map((s) => ({ type: 'image', attrs: { src: s } })) });
const srcsOf = (d: { content: Array<{ attrs: { src: string } }> }) => d.content.map((n) => n.attrs.src);
const caught = async (p: Promise<unknown>): Promise<Error | null> => { try { await p; } catch (e) { return e as Error; } return null; };

const SUPPORT = `org/${ORG}/support/11-00000000-0000-4000-8000-000000000001.webp`;
const WIKI = `org/${ORG}/wiki/aaaaaaaa-0000-4000-8000-000000000001.webp`;
const GOV = `org/${ORG}/government/aaaaaaaa-0000-4000-8000-000000000002.webp`;
const BILL = `org/${ORG}/legislation/aaaaaaaa-0000-4000-8000-000000000003.webp`;
const OTHER_FOLDER = `org/${ORG}/rank/aaaaaaaa-0000-4000-8000-000000000004.webp`;
const NESTED = `org/${ORG}/wiki/deeper/aaaaaaaa-0000-4000-8000-000000000005.webp`;

let png: Buffer;
beforeEach(async () => {
    resetSupportWorld();
    listsFail = false;
    png ??= await sharpReal({ create: { width: 32, height: 24, channels: 3, background: '#224466' } }).png().toBuffer();
});

describe('LOW 9: a document signs only its own folders, never a support picture', () => {
    it('on read: a support key (and any other folder, or a nested key) is dropped and never signed; the doc folders are signed', async () => {
        for (const k of [SUPPORT, WIKI, GOV, BILL, OTHER_FOLDER, NESTED]) seedObject(k, 1000);
        const out = await signDocMediaForClient(ORG, doc([SUPPORT, WIKI, GOV, BILL, OTHER_FOLDER, NESTED]));
        const signed = world.signed.map((s) => s.key);
        expect(signed).toEqual(expect.arrayContaining([WIKI, GOV, BILL]));
        expect(signed).not.toContain(SUPPORT);
        expect(signed).not.toContain(OTHER_FOLDER);
        expect(signed).not.toContain(NESTED);
        expect(srcsOf(out)).toHaveLength(3);
        expect(srcsOf(out).every((s: string) => s.startsWith('https://store.test/sign/'))).toBe(true);
    });

    it('On read, a document holding only a support key reads with that image dropped and no signing call', async () => {
        seedObject(SUPPORT, 1000);
        const external = 'https://images.example.com/banner.png';
        const out = await signDocMediaForClient(ORG, doc([SUPPORT, external]));
        expect(srcsOf(out)).toEqual([external]);
        expect(JSON.stringify(out)).not.toContain('support/');
        expect(world.signed).toEqual([]);
    });

    it('on save: a support key or its signed address is dropped, a doc folder key kept', () => {
        const signedSupport = `https://proj.supabase.co/storage/v1/object/sign/org-media/${SUPPORT}?token=t`;
        expect(srcsOf(normalizeDocMediaForStorage(ORG, doc([SUPPORT, signedSupport, WIKI])))).toEqual([WIKI]);
        expect(srcsOf(sanitizeDocKeepingOwnMedia(ORG, doc([SUPPORT, WIKI]), 'wikiPage'))).toEqual([WIKI]);
    });

    it("a wiki page's cover naming a support picture is dropped, never signed", async () => {
        seedObject(SUPPORT, 1000);
        const page = await signWikiPageMedia(ORG, { content: doc([]), coverImageUrl: SUPPORT });
        expect(page.coverImageUrl).toBeNull();
        expect(world.signed).toEqual([]);
    });
});

describe('LOW 10: the org media cap is settled after the write', () => {
    it('an upload a racing one left over the cap is taken back and refused in words; the racer stands', async () => {
        seedObject(`org/${ORG}/wiki/base.webp`, MAX_ORG_STORAGE_BYTES - 200_000);
        const racer = `org/${ORG}/wiki/racer.webp`;
        // The racing upload lands between this one's check and its write: neither saw the other before the write.
        world.onUpload = () => { world.onUpload = null; seedObject(racer, 199_999); };
        const err = await caught(uploadOrgMedia(ORG, 'wiki', png));
        expect(err?.message).toBe(ORG_STORAGE_FULL_WORDS);
        expect([...world.objects.keys()].filter((k) => k.startsWith(`org/${ORG}/wiki/`)).sort()).toEqual([`org/${ORG}/wiki/base.webp`, racer]);
        expect(await getOrgStorageBytes(ORG)).toBeLessThanOrEqual(MAX_ORG_STORAGE_BYTES);
    });

    it('under the cap the upload stands; a settle read that fails takes it back and refuses', async () => {
        const ok = await uploadOrgMedia(ORG, 'wiki', png);
        expect(world.objects.has(ok.key)).toBe(true);
        world.onUpload = () => { world.onUpload = null; listsFail = true; };
        const err = await caught(uploadOrgMedia(ORG, 'wiki', png));
        expect(err?.message).toBe('Upload failed');
        listsFail = false;
        expect([...world.objects.keys()].filter((k) => k.startsWith(`org/${ORG}/wiki/`))).toEqual([ok.key]);
    });
});

// Map either feature back to the public bucket and its upload leaves for org-public-media (the fixture refuses it) with a
// public address the world can open.
describe('An Academy cover and a Quartermaster picture upload to the private bucket', () => {
    it('each lands in org-media under its own folder; the answer is its key and a short-lived signed preview', async () => {
        for (const feature of ['academy', 'quartermaster'] as const) {
            const res = await uploadOrgMedia(ORG, feature, png);
            expect(res.visibility).toBe('private');
            expect(res.key.startsWith(`org/${ORG}/${feature}/`)).toBe(true);
            expect(world.objects.has(res.key)).toBe(true);
            expect(res.url).toMatch(new RegExp(`^https://store\\.test/sign/org/${ORG}/${feature}/`));
        }
    });
});

// Drop the kind's folder from signWikiPageMedia (or from a bill's, a motion's or the constitution's read,
// tests/govReadsDispatch.test.ts) and a picture of another document kind is signed for this one's readers.
describe("A document signs only its own kind's folder", () => {
    it("a wiki page signs its wiki pictures only; a bill's or the constitution's picture in it, or as its cover, reads as none", async () => {
        for (const k of [WIKI, GOV, BILL]) seedObject(k, 1000);
        const page = await signWikiPageMedia(ORG, { content: doc([WIKI, GOV, BILL]), coverImageUrl: BILL });
        expect(world.signed.map((s) => s.key)).toEqual([WIKI]);
        expect(srcsOf(page.content as never)).toHaveLength(1);
        expect(page.coverImageUrl).toBeNull();
    });

    it("each kind's folder alone is signed when named", async () => {
        for (const k of [WIKI, GOV, BILL]) seedObject(k, 1000);
        const { LEGISLATION_MEDIA, GOVERNMENT_MEDIA } = await import('../lib/orgMediaDocs');
        expect(srcsOf(await signDocMediaForClient(ORG, doc([WIKI, GOV, BILL]), LEGISLATION_MEDIA))).toHaveLength(1);
        expect(srcsOf(await signDocMediaForClient(ORG, doc([WIKI, GOV, BILL]), GOVERNMENT_MEDIA))).toHaveLength(1);
        expect(world.signed.map((s) => s.key)).toEqual([BILL, GOV]);
    });
});

// Drop the uploader from a document upload's name and no saver can show a picture is theirs (bindDocMediaToSaver then drops
// every new one), or name another feature's upload and it reads as a document's.
describe("A document picture is named for its uploader", () => {
    it('a wiki, government or legislation upload carries the uploader; another feature, or no uploader, does not', async () => {
        const { docKeyUploader } = await import('../lib/storage');
        for (const feature of ['wiki', 'government', 'legislation'] as const) {
            const res = await uploadOrgMedia(ORG, feature, png, { uploaderId: 11 });
            expect(res.key).toMatch(new RegExp(`^org/${ORG}/${feature}/11-[0-9a-f-]{36}\\.webp$`));
            expect(docKeyUploader(ORG, res.key)).toBe(11);
        }
        const unnamed = await uploadOrgMedia(ORG, 'wiki', png);
        expect(docKeyUploader(ORG, unnamed.key)).toBeNull();
        const academy = await uploadOrgMedia(ORG, 'academy', png, { uploaderId: 11 });
        expect(academy.key).toMatch(new RegExp(`^org/${ORG}/academy/[0-9a-f-]{36}\\.webp$`));
        expect(docKeyUploader(ORG, academy.key)).toBeNull();
        expect(docKeyUploader('another-org', `org/${ORG}/wiki/11-aaaaaaaa-0000-4000-8000-000000000001.webp`)).toBeNull();
    });
});
