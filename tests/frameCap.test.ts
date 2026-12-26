// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import sharpReal from 'sharp';

// =============================================================================
// The picture's storage and its claim (lib/storage.ts `support`, lib/db/support/frames.ts, file.ts)
// =============================================================================
// The REAL upload and filing over the support fake and its private bucket. A picture is re-encoded (metadata gone), at most
// 400 KiB, five an hour per member, and the org's pictures have their own 20 MiB cap, counted from support/ alone and left out of
// the org's media cap. The filing claims a key only of its own org and member, held by no report, in storage and under the cap;
// anything else files the report WITHOUT the picture and says why: a full cap never refuses a report.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/supportDb')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/supportDb')).commonOverrides(),
}));
const au = vi.hoisted(() => ({ events: [] as Array<Record<string, unknown>> }));
vi.mock('../lib/audit', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/audit')>()),
    securityAudit: (f: Record<string, unknown>) => { au.events.push(f); },
}));
// The re-encode's output, stood in for only where a test sets it (the 400 KiB rule); otherwise sharp is real.
const sh = vi.hoisted(() => ({ out: null as Buffer | null }));
vi.mock('sharp', async (importOriginal) => {
    const mod = await importOriginal<{ default: (...a: unknown[]) => object }>();
    const wrap = (...args: unknown[]) => {
        const inst = mod.default(...args) as Record<string | symbol, unknown>;
        if (!sh.out) return inst;
        const out = sh.out;
        const proxy: object = new Proxy(inst, {
            get(t, p) {
                if (p === 'toBuffer') return async () => out;
                const v = t[p];
                return typeof v === 'function' ? (...a: unknown[]) => { const r = (v as (...x: unknown[]) => unknown).apply(t, a); return r === t ? proxy : r; } : v;
            },
        });
        return proxy;
    };
    return { ...mod, default: wrap };
});

const { resetSupportWorld, seedUser, seedObject, world, reports, ORG, OTHER_ORG } = await import('./fixtures/supportDb');
const storage = await import('../lib/storage');
const { uploadOrgMedia, getOrgStorageBytes, getOrgFrameBytes, FRAME_ORG_CAP_BYTES, FRAME_MAX_BYTES, FRAME_UPLOAD_REFUSALS, MAX_ORG_STORAGE_BYTES } = storage;
const { fileSupportReport } = await import('../lib/db/support/file');
const { readMyReports } = await import('../lib/db/support/mine');
const { supportActions } = await import('../api/actions/support');
const { FRAME_WORDS } = await import('../lib/support/frames');

const T0 = Date.parse('2026-11-14T12:00:00.000Z');
const MEMBER = { id: 11, roleId: 2, permissions: [] as string[] };
const OTHER = { id: 13, roleId: 2, permissions: [] as string[] };
const KEY_RE = new RegExp(`^org/${ORG}/support/11-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.webp$`);
const MiB = 1024 * 1024;

let png: Buffer;
let seq = 0;
const keyOf = (userId: number, org = ORG) => `org/${org}/support/${userId}-${(++seq).toString(16).padStart(8, '0')}-0000-4000-8000-000000000000.webp`;
const isoAgo = (ms: number) => new Date(T0 - ms).toISOString();
const caught = async (p: Promise<unknown>): Promise<unknown> => { try { await p; } catch (e) { return e; } return null; };
const frameObjects = () => [...world.objects.keys()].filter((k) => k.startsWith(`org/${ORG}/support/`));

const envelope = (over: Record<string, unknown> = {}) => ({
    screen: { view: 'dispatch', record: null }, build: { version: '16.0.0', deploy: 'd4a91f2' }, clicks: [], console: ['GET /api/query 500'], struck: [], ...over,
});
const file = (frameKey: unknown, who = MEMBER, over: Record<string, unknown> = {}, words = 'The board froze', org = ORG) =>
    fileSupportReport(org, who, 'bug', { words, envelope: envelope(over), frameKey }, Date.now());

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(T0));
    resetSupportWorld();
    au.events = [];
    sh.out = null;
    seedUser({ id: MEMBER.id });
    seedUser({ id: OTHER.id });
    seedUser({ id: 21, org: OTHER_ORG });
    png ??= await sharpReal({ create: { width: 64, height: 48, channels: 3, background: '#336699' } })
        .withMetadata({ exif: { IFD0: { Copyright: 'a secret maker' } } }).jpeg().toBuffer();
});
afterEach(() => { vi.useRealTimers(); });

describe('the upload (lib/storage.ts, `support`)', () => {
    it('lands re-encoded as webp with no metadata, under a key that names its uploader, with no preview URL', async () => {
        expect((await sharpReal(png).metadata()).exif).toBeDefined();
        const r = await uploadOrgMedia(ORG, 'support', png, { uploaderId: MEMBER.id });
        expect(r).toEqual({ url: null, key: expect.stringMatching(KEY_RE), visibility: 'private' });
        const meta = await sharpReal(world.objects.get(r.key)?.body as Buffer).metadata();
        expect(meta.format).toBe('webp');
        expect(meta.exif).toBeUndefined();
    });

    it('needs its uploader', async () => {
        expect(await caught(uploadOrgMedia(ORG, 'support', png))).toBeInstanceOf(Error);
        expect(frameObjects()).toEqual([]);
    });

    it('is at most 400 KiB after the re-encode', async () => {
        sh.out = Buffer.alloc(FRAME_MAX_BYTES + 1);
        expect((await caught(uploadOrgMedia(ORG, 'support', png, { uploaderId: MEMBER.id })) as Error).message).toBe('Image too large');
        sh.out = Buffer.alloc(FRAME_MAX_BYTES);
        expect((await uploadOrgMedia(ORG, 'support', png, { uploaderId: MEMBER.id })).key).toMatch(KEY_RE);
        expect(FRAME_MAX_BYTES).toBe(400 * 1024);
    });

    it('full: the org\'s pictures at the cap refuse the next one, and nothing lands', async () => {
        seedObject(keyOf(OTHER.id), FRAME_ORG_CAP_BYTES - 10, isoAgo(5 * 3_600_000));
        expect((await caught(uploadOrgMedia(ORG, 'support', png, { uploaderId: MEMBER.id })) as Error).message).toBe(FRAME_UPLOAD_REFUSALS.full);
        expect(frameObjects()).toHaveLength(1);
        expect(FRAME_ORG_CAP_BYTES).toBe(20 * MiB);
    });

    it('the pictures are counted from support/ alone, and left out of the org\'s media cap', async () => {
        seedObject(keyOf(OTHER.id), 19 * MiB);
        seedObject(`org/${ORG}/wiki/a.webp`, 1000);
        seedObject(`org/${OTHER_ORG}/support/21-00000000-0000-4000-8000-000000000000.webp`, 5 * MiB);
        expect(await getOrgFrameBytes(ORG)).toBe(19 * MiB);
        expect(await getOrgStorageBytes(ORG)).toBe(1000);
        // A full media cap does not stop a picture, and a full picture cap does not stop an org image.
        seedObject(`org/${ORG}/wiki/b.webp`, MAX_ORG_STORAGE_BYTES);
        expect((await uploadOrgMedia(ORG, 'support', png, { uploaderId: MEMBER.id })).key).toMatch(KEY_RE);
    });

    it('five an hour per member, read from storage: the sixth is refused, another member\'s and an older one do not count', async () => {
        for (let i = 0; i < 4; i++) seedObject(keyOf(MEMBER.id), 1000, isoAgo(10 * 60_000));
        seedObject(keyOf(MEMBER.id), 1000, isoAgo(61 * 60_000));
        for (let i = 0; i < 5; i++) seedObject(keyOf(OTHER.id), 1000, isoAgo(60_000));
        seedObject(keyOf(111), 1000, isoAgo(60_000));
        expect((await uploadOrgMedia(ORG, 'support', png, { uploaderId: MEMBER.id })).key).toMatch(KEY_RE);
        const before = frameObjects().length;
        expect((await caught(uploadOrgMedia(ORG, 'support', png, { uploaderId: MEMBER.id })) as Error).message).toBe(FRAME_UPLOAD_REFUSALS.limit);
        expect(frameObjects()).toHaveLength(before);
    });

    it('an upload that lands as the sixth beside a racing one is taken back and refused', async () => {
        for (let i = 0; i < 4; i++) seedObject(keyOf(MEMBER.id), 1000, isoAgo(10 * 60_000));
        world.onUpload = () => { world.onUpload = null; seedObject(keyOf(MEMBER.id), 1000, isoAgo(1)); };
        expect((await caught(uploadOrgMedia(ORG, 'support', png, { uploaderId: MEMBER.id })) as Error).message).toBe(FRAME_UPLOAD_REFUSALS.limit);
        expect(frameObjects()).toHaveLength(5);
        expect(world.removedObjects).toHaveLength(1);
    });
});

describe('the purge', () => {
    it('an org purged takes its pictures with it (purgeOrgMediaPrefix lists support/ too); another org keeps its own', async () => {
        const mine = seedObject(keyOf(MEMBER.id));
        const theirs = seedObject(keyOf(21, OTHER_ORG));
        await storage.purgeOrgMediaPrefix(ORG);
        expect(world.objects.has(mine)).toBe(false);
        expect(world.objects.has(theirs)).toBe(true);
    });
});

describe('the filing claims a picture (support:file_report)', () => {
    it('its own key, in storage, under the cap: frame_path and frame_bytes, no words', async () => {
        const key = seedObject(keyOf(MEMBER.id), 123_456);
        const r = await file(key);
        expect(r).toEqual({ reportId: expect.any(String), witnessed: false });
        expect(reports()[0]).toMatchObject({ frame_path: key, frame_bytes: 123_456, frame_sent: false });
        // My reports offers it (hasFrame), never its key.
        const mine = await readMyReports(ORG, MEMBER.id, { after: null });
        expect(mine.supportMine[0].hasFrame).toBe(true);
        expect(JSON.stringify(mine).includes(key)).toBe(false);
    });

    it('full: the report files WITHOUT the picture and says so', async () => {
        const key = seedObject(keyOf(MEMBER.id), 100_000);
        seedObject(keyOf(OTHER.id), FRAME_ORG_CAP_BYTES);
        const r = await file(key);
        expect(r.frameWords).toBe(FRAME_WORDS.capFull);
        expect(reports()).toHaveLength(1);
        expect(reports()[0].frame_path ?? null).toBeNull();
    });

    it('another org\'s key: files without it, "couldn\'t be found", one audit record with ids', async () => {
        const key = seedObject(keyOf(MEMBER.id, OTHER_ORG));
        const r = await file(key);
        expect(r.frameWords).toBe(FRAME_WORDS.notFound);
        expect(reports()[0].frame_path ?? null).toBeNull();
        expect(au.events).toEqual([{ event: 'authz.support_frame.denied', outcome: 'denied', organizationId: ORG, actorUserId: MEMBER.id, action: 'support:file_report' }]);
    });

    it('another member\'s key: files without it, in the same words', async () => {
        const key = seedObject(keyOf(OTHER.id));
        const r = await file(key);
        expect(r.frameWords).toBe(FRAME_WORDS.notFound);
        expect(reports()[0].frame_path ?? null).toBeNull();
        expect(au.events).toHaveLength(1);
    });

    it('a key filed twice: the second report goes without it', async () => {
        const key = seedObject(keyOf(MEMBER.id));
        await file(key, MEMBER, {}, 'The board froze');
        const second = await file(key, MEMBER, { screen: { view: 'requests', record: null } }, 'Something else entirely');
        expect(second.frameWords).toBe(FRAME_WORDS.alreadySent);
        expect(reports().map((r) => r.frame_path ?? null)).toEqual([key, null]);
    });

    it('two filings claiming one key at the same moment: one holds it (UNIQUE frame_path), the other goes without', async () => {
        const key = seedObject(keyOf(MEMBER.id));
        world.beforeRun = (call) => {
            if (call.table === 'support_reports' && call.verb === 'insert' && call.rows?.[0]?.frame_path === key) {
                world.beforeRun = null;
                world.tables.support_reports.push({ ...reportsRow(), frame_path: key });
            }
        };
        const r = await file(key);
        expect(r.frameWords).toBe(FRAME_WORDS.alreadySent);
        expect(reports().filter((x) => x.frame_path === key)).toHaveLength(1);
        expect(reports().find((x) => x.id === r.reportId)?.frame_path ?? null).toBeNull();
    });

    it('a key not in storage, or not a picture key at all: files without it', async () => {
        expect((await file(keyOf(MEMBER.id))).frameWords).toBe(FRAME_WORDS.notFound);
        expect((await file(`org/${ORG}/wiki/x.webp`, MEMBER, { screen: { view: 'requests', record: null } }, 'Another')).frameWords).toBe(FRAME_WORDS.notFound);
        expect(reports().every((x) => (x.frame_path ?? null) === null)).toBe(true);
    });

    it('a struck screen line: the picture does not go (it could never be judged by its screen)', async () => {
        const key = seedObject(keyOf(MEMBER.id));
        const r = await file(key, MEMBER, { screen: null, struck: ['screen'] });
        expect(r.frameWords).toBe(FRAME_WORDS.noScreen);
        expect(reports()[0].frame_path ?? null).toBeNull();
    });

    it('storage down: files without it, "couldn\'t be checked"', async () => {
        const key = seedObject(keyOf(MEMBER.id));
        world.storageFails = true;
        const r = await file(key);
        expect(r.frameWords).toBe(FRAME_WORDS.unchecked);
        expect(reports()).toHaveLength(1);
    });

    it('a witness takes no picture and says so', async () => {
        const first = await file(seedObject(keyOf(MEMBER.id)));
        const again = await file(seedObject(keyOf(MEMBER.id)));
        expect(again).toEqual({ reportId: first.reportId, witnessed: true, frameWords: FRAME_WORDS.witness });
        expect(reports()).toHaveLength(1);
    });

    it('an ask never reads a key; a report with no key has no words', async () => {
        const key = seedObject(keyOf(MEMBER.id));
        const ask = await fileSupportReport(ORG, MEMBER, 'ask', { words: 'Dark mode', envelope: envelope(), frameKey: key });
        expect(ask.frameWords).toBeUndefined();
        expect(reports()[0].frame_path ?? null).toBeNull();
        expect(await file(undefined, MEMBER, {}, 'Plain')).toEqual({ reportId: expect.any(String), witnessed: false });
    });

    it('through the action: the key goes in, the words come back', async () => {
        const key = seedObject(keyOf(OTHER.id));
        const r = await supportActions['support:file_report']({ organizationId: ORG, user: MEMBER, words: 'Froze', envelope: envelope(), frameKey: key } as never);
        expect(r).toMatchObject({ success: true, witnessed: false, frameWords: FRAME_WORDS.notFound });
        const own = seedObject(keyOf(MEMBER.id));
        await supportActions['support:file_report']({ organizationId: ORG, user: MEMBER, words: 'Froze again elsewhere', envelope: envelope({ screen: { view: 'requests', record: null } }), frameKey: own } as never);
        expect(reports().some((x) => x.frame_path === own)).toBe(true);
    });
});

function reportsRow(): Record<string, unknown> {
    const at = new Date(T0 - 1000).toISOString();
    return {
        id: '0f000000-0000-4000-8000-000000000001', organization_id: ORG, kind: 'bug', reporter_id: OTHER.id, portal_user_id: null, screen: 'dispatch',
        words: 'racing', what_instead: null, blocking: false, envelope: null, frame_bytes: 1, frame_sent: false, frame_deleted_at: null, lane: 'app',
        state: 'with_org', state_words: null, credit_ok: false, fingerprint: 'bug:0000000000000009', witness_count: 1, merged_into: null, thread_id: null,
        origin: 'org', escalated_at: null, escalated_by: null, question: null, answer: null, answered_at: null, valve_offered_at: null, billing_kind: null,
        billing_invoices: [], checklist: null, last_moved_at: at, closed_at: null, created_at: at,
    };
}
