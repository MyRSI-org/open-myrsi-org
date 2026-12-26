import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FakePostgrest, FakeCall } from './helpers/fakePostgrest';
import { meterOf } from './helpers/egressMeter';

// =============================================================================
// The settings filter: org_media_gc's reference read takes an org's settings rows by key (lib/orgMediaGc.ts
// SETTINGS_REFERENCE_KEYS: the five blobs it reads an image from), on its pages and its exact count alike, where it read
// every settings row the org holds: its encrypted secrets, its Discord set-up, its operations and Government configuration
// and the rest, each dropped on arrival. The schedule is unchanged (daily).
//
// Run for real (runOrgMediaGc) on fakePostgrest in the meter's mode (`project` and `projectEmbeds`), with one old orphan in
// Storage so the reference set is read, and an org's settings as a live org holds them (17 rows: the five image blobs, a
// 6 KB terms of service in brandingConfig, `enc:` secrets in the real lib/crypto.ts shape, 15 Discord snowflakes, the move
// record). Two things are asserted:
//   - "reads N bytes, was M": N measured here, M measured by this same file on perf-w6/meter's tip (e95f90d plus the meter),
//     where the figure test fails (it reads M there), frozen in a comment beside it.
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const NOW = 1_700_000_000_000;
const H = 3_600_000;
const PUB = 'org-public-media';
const PRIV = 'org-media';

const h = vi.hoisted(() => ({
    fake: null as unknown as FakePostgrest,
    /** The key filter not applied (every row the org holds). */
    unfiltered: false,
    listData: {} as Record<string, Array<Record<string, unknown>>>,
    removed: [] as Array<{ bucket: string; keys: string[] }>,
}));

vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    h.fake = makeFakePostgrest();
    const from = (table: string) => {
        const b = h.fake.supabase.from(table) as Record<string, unknown>;
        const inner = b.in as (c: string, v: unknown[]) => unknown;
        b.in = (c: string, v: unknown[]) => (h.unfiltered && table === 'settings' && c === 'key' ? b : inner(c, v));
        return b;
    };
    const storage = {
        from: (bucket: string) => ({
            list: async (path: string, o?: { limit?: number; offset?: number }) => ({ data: (h.listData[`${bucket}:${path}`] ?? []).slice(o?.offset ?? 0, (o?.offset ?? 0) + (o?.limit ?? Infinity)), error: null }),
            remove: async (keys: string[]) => { h.removed.push({ bucket, keys }); return { data: {}, error: null }; },
        }),
    };
    return { ...(await importOriginal<object>()), supabase: { from, storage } };
});

const { runOrgMediaGc } = await import('../lib/orgMediaGc');

const pubUrl = (key: string) => `https://proj.supabase.co/storage/v1/object/public/${PUB}/${key}`;
const folder = (name: string) => ({ name, id: null, metadata: null });
const file = (name: string, created: number) => ({ name, id: `i-${name}`, created_at: new Date(created).toISOString(), metadata: { size: 1000 } });
/** A value in lib/crypto.ts's shape: `enc:`, a 16-byte IV, a 16-byte tag and a body, each base64. */
const enc = (n: number, len: number) => `enc:${Buffer.alloc(16, n).toString('base64')}:${Buffer.alloc(16, n + 1).toString('base64')}:${Buffer.alloc(len, n + 2).toString('base64')}`;
const snowflake = (i: number) => String(1100000000000000000n + BigInt(i) * 7919n);
const doc = (src: string | null) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Welcome aboard. Read the handbook before your first operation.' }] }, ...(src ? [{ type: 'image', attrs: { src } }] : [])] });
const key = (name: string) => `org/${ORG}/branding/${name}.webp`;

/** One org's settings rows as a live org holds them. Each image key names its own picture (`img(<key>)`). */
function settingsRows(img: (k: string) => string | null): Array<{ organization_id: string; key: string; value: unknown }> {
    const row = (k: string, value: unknown) => ({ organization_id: ORG, key: k, value });
    return [
        row('brandingConfig', { orgName: 'Iron Tide', primaryColor: '#3a7bd5', iconUrl: img('brandingConfig'), termsOfService: 'The terms of membership. '.repeat(250), privacyPolicy: 'How we hold your data. '.repeat(40) }),
        row('openGraphConfig', { title: 'Iron Tide', description: 'A Star Citizen organisation.', imageUrl: img('openGraphConfig'), faviconUrl: null, pwaIconUrl: null }),
        row('publicPageConfig', { enabled: true, heroImageUrl: img('publicPageConfig'), blurb: JSON.stringify(doc(null)), recruiting: true }),
        row('heroCardConfig', { enabled: true, backgroundImageUrl: img('heroCardConfig'), headline: 'Fly with us' }),
        row('wikiHomeConfig', { welcomeContent: doc(img('wikiHomeConfig')), pinned: [1, 2, 3] }),
        row('discordConfig', {
            enabled: true, guildId: snowflake(0), clientId: snowflake(1), clientSecret: enc(1, 32), botToken: enc(3, 72),
            adminChannelId: snowflake(2), announcementChannelId: snowflake(3),
            roleMappings: Array.from({ length: 11 }, (_, i) => ({ discordRoleId: snowflake(4 + i), roleId: i + 1 })),
        }),
        row('aiConfig', { enabled: true, provider: 'gemini', apiKey: enc(5, 40), model: 'gemini-flash' }),
        row('radioConfig', { enabled: true, url: 'wss://voice.example.com', apiKey: enc(7, 24), apiSecret: enc(9, 48) }),
        row('starCommsConfig', { enabled: false, baseUrl: 'https://comms.example.com', apiKey: enc(11, 40) }),
        row('systemConfig', { appUrl: 'https://irontide.example.com', welcomeMessage: 'Welcome to the dashboard.' }),
        row('operationsConfig', { debriefDays: 14, seatRoles: [{ label: 'Pilot', tenths: 10 }, { label: 'Gunner', tenths: 8 }, { label: 'Medic', tenths: 9 }] }),
        row('governmentsConfig', { enabled: true, officeGrants: false }),
        row('requestsConfig', { categories: ['Rescue', 'Escort', 'Transport', 'Mining'], autoAssign: false }),
        row('notificationPrefs', { digest: 'daily' }),
        row('externalTools', [{ name: 'Erkul', url: 'https://www.erkul.games' }, { name: 'SC Trade Tools', url: 'https://sc-trade.tools' }]),
        row('dutyConfig', { modes: ['standing', 'shift'], defaultMode: 'standing' }),
        // The move record: read by its own keyed read (2b), never by the reference read's pages.
        row('brandingMove', { version: 1, rev: 1, state: 'done', dismissedAt: '2026-12-01T10:00:00.000Z', rows: [] }),
    ];
}

function seed(img: (k: string) => string | null): void {
    h.fake.reset();
    h.fake.project = true;
    h.fake.projectEmbeds = true;
    h.unfiltered = false;
    h.removed = [];
    h.fake.tables = {
        organizations: [{ id: ORG }],
        settings: settingsRows(img),
        wiki_pages: [{ id: 'a0000000-0000-4000-8000-000000000001', organization_id: ORG, cover_image_url: null, content: doc(null) }],
    };
    // Storage: each image a key may name, past the grace, and one old orphan (so the reference set is read).
    const names = ['brandingConfig', 'openGraphConfig', 'publicPageConfig', 'heroCardConfig', 'wikiHomeConfig', 'discordConfig', 'orphan'];
    h.listData = {
        [`${PUB}:org/${ORG}`]: [folder('branding')],
        [`${PUB}:org/${ORG}/branding`]: names.map((n) => file(`${n}.webp`, NOW - 100 * H)),
        [`${PRIV}:org/${ORG}`]: [],
    };
}

const deleted = () => h.removed.flatMap((r) => r.keys).sort();
const isSettingsPage = (c: FakeCall) => c.table === 'settings' && c.select === 'key, value' && !c.filters.some(([op, col, v]) => op === 'eq' && col === 'key' && v === 'brandingMove');

/** One run, and what it read of the settings rows: the reference read's pages alone (the move record's read is apart). */
async function run(opts: { unfiltered?: boolean } = {}) {
    h.unfiltered = opts.unfiltered === true;
    h.removed = [];
    const mark = h.fake.calls.length;
    await runOrgMediaGc(NOW);
    const calls = h.fake.calls.slice(mark);
    const pages = calls.filter(isSettingsPage);
    const m = meterOf({ calls: pages });
    return { deleted: deleted(), keys: pages.flatMap((c) => (c.rows ?? []).map((r) => r.key as string)), body: m.total.body, gzip: m.total.gzip };
}

const EVERY = (k: string) => pubUrl(key(k));

beforeEach(() => seed(EVERY));

describe('The GC reads only the settings rows it takes a reference from', () => {
    it('the answer is unchanged: an image under each of the five keys is kept, the orphan goes, as with every row read', async () => {
        const before = await run({ unfiltered: true });
        const after = await run();
        expect(after.deleted).toEqual(before.deleted);
        // A key the GC never took a reference from (discordConfig here) is not a reference before or after.
        expect(after.deleted).toEqual([key('discordConfig'), key('orphan')].sort());
    });

    for (const only of ['brandingConfig', 'openGraphConfig', 'publicPageConfig', 'heroCardConfig', 'wikiHomeConfig']) {
        it(`the answer is unchanged with an image named only under ${only}`, async () => {
            seed((k) => (k === only ? EVERY(k) : null));
            const before = await run({ unfiltered: true });
            const after = await run();
            expect(after.deleted).toEqual(before.deleted);
            expect(after.deleted).not.toContain(key(only));
            expect(after.deleted).toContain(key('orphan'));
        });
    }

    it('a settings read that fails still skips the org: nothing is deleted', async () => {
        h.fake.failOn('settings', 1);
        const after = await run();
        expect(after.deleted).toEqual([]);
    });

    it('reads N bytes, was M: one org\'s settings, the five image blobs of 17 rows', async () => {
        const after = await run();
        expect(after.keys.sort()).toEqual(['brandingConfig', 'heroCardConfig', 'openGraphConfig', 'publicPageConfig', 'wikiHomeConfig']);
        // M, measured by this file on perf-w6/meter (e95f90d plus the meter): { body: 11405, gzip: 1426 }, every one of the 17 rows,
        // the four secret-holding blobs and the move record included. N: the five rows the references are read from, about 23%
        // less body and 55% less gzip (most of what is left is brandingConfig's terms of service, which the GC does not read).
        expect({ body: after.body, gzip: after.gzip }).toEqual({ body: 8759, gzip: 643 });
        const before = await run({ unfiltered: true });
        expect(before.keys).toHaveLength(17);
        expect({ body: before.body, gzip: before.gzip }).toEqual({ body: 11405, gzip: 1426 });
    });
});
