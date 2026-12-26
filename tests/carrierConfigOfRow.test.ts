// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// 16.0.6 — one judge for a carrier's settings row, read or listed.
//
// The comms minute pass (lib/commsCut.ts runNetChecks) lists every org's radioConfig row WITH its value (still encrypted) and
// judges each org from its listed row instead of reading it again (readLiveKitRooms, carrierOf). readCarrierConfig judges the row
// it reads by the same function, carrierConfigOfRow. What this pins:
//   - parity: for every row shape (no value, not an object, fields absent, empty, corrupt, plain, encrypted, undecryptable), the
//     read row and the listed row are judged identically: `configured`, `unconfigured` or `unreadable` with the same why;
//   - readLiveKitRooms answers the same with the listed row as with its own read, and makes no settings read for the listed row;
//   - a row listed for another org is never used: the org reads its own;
//   - a failed read is still `unreadable` (read_failed), never `unconfigured`.
// These run the real crypto: an undecryptable secret is a real decrypt throw.
// =============================================================================

const h = vi.hoisted(() => ({
    /** What the settings read answers: the row's value (absent: no row), or a failed read. */
    value: undefined as unknown,
    hasRow: true,
    fail: false,
    reads: [] as Array<{ table: string; columns: string; filters: Array<[string, unknown]> }>,
    listRooms: 0,
}));

vi.mock('../lib/supabaseServer.js', () => {
    const from = (table: string) => {
        const call = { table, columns: '', filters: [] as Array<[string, unknown]> };
        const builder = {
            select(columns: string) { call.columns = columns; return builder; },
            eq(column: string, v: unknown) { call.filters.push([column, v]); return builder; },
            async maybeSingle() {
                h.reads.push(call);
                if (h.fail) return { data: null, error: { code: 'XX000', message: 'boom' } };
                if (!h.hasRow) return { data: null, error: null };
                const key = call.filters.find(([c]) => c === 'key')?.[1];
                return { data: { key, value: h.value }, error: null };
            },
        };
        return builder;
    };
    return { supabase: { from }, handleSupabaseError: () => undefined };
});
vi.mock('../lib/livekitRooms.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/livekitRooms')>()),
    listRooms: async () => { h.listRooms++; return []; },
}));

const { carrierConfigOfRow, readCarrierConfig, CARRIER_SETTINGS_KEY } = await import('../lib/carrierConfig');
const { readLiveKitRooms } = await import('../lib/radio');
const { encryptSecret } = await import('../lib/crypto');

const ORG = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const OTHER = 'bbbbbbbb-0000-4000-8000-0000000000b1';
const URL = 'wss://lk.example.com';

function foreignCipher(plain: string): string {
    const realKey = process.env.SECRETS_ENCRYPTION_KEY;
    process.env.SECRETS_ENCRYPTION_KEY = 'a-different-key-than-the-one-the-server-holds';
    try {
        return encryptSecret(plain);
    } finally {
        process.env.SECRETS_ENCRYPTION_KEY = realKey;
    }
}

/** Every shape a settings value can take, by name. `undefined` with hasRow false is "no row". */
const LIVEKIT_VALUES: Array<[string, unknown]> = [
    ['a null value', null],
    ['a value that is a string', 'wss://lk.example.com'],
    ['a value that is a number', 42],
    ['a value that is an array', [URL, 'k', 's']],
    ['an empty object', {}],
    ['the url alone', { url: URL }],
    ['empty strings', { url: '', apiKey: '', apiSecret: '' }],
    ['blank strings', { url: ' ', apiKey: 'k', apiSecret: 's' }],
    ['a masked object in place of the key', { url: URL, apiKey: { configured: true, hint: '••••ekey' }, apiSecret: 's' }],
    ['a number in place of the secret', { url: URL, apiKey: 'k', apiSecret: 7 }],
    ['plain credentials', { url: URL, apiKey: 'devkey', apiSecret: 'devsecret', channelName: 'dispatch' }],
    ['encrypted credentials', { url: URL, apiKey: encryptSecret('devkey'), apiSecret: encryptSecret('devsecret') }],
    ['a secret under another key', { url: URL, apiKey: encryptSecret('devkey'), apiSecret: foreignCipher('devsecret') }],
    ['a secret that is ciphertext garbage', { url: URL, apiKey: 'enc:not-really', apiSecret: 's' }],
];

const STARCOMMS_VALUES: Array<[string, unknown]> = [
    ['a null value', null],
    ['a value that is a string', 'https://shard.example.com'],
    ['the base url alone', { baseUrl: 'https://shard.example.com' }],
    ['a corrupt key', { baseUrl: 'https://shard.example.com', apiKey: ['x'] }],
    ['plain', { baseUrl: 'https://shard.example.com', apiKey: 'scok_1' }],
    ['encrypted', { baseUrl: 'https://shard.example.com', apiKey: encryptSecret('scok_1') }],
    ['undecryptable', { baseUrl: 'https://shard.example.com', apiKey: foreignCipher('scok_1') }],
];

beforeEach(() => {
    h.value = undefined;
    h.hasRow = true;
    h.fail = false;
    h.reads = [];
    h.listRooms = 0;
});

describe('parity: the listed row and the read row are judged by the same lines', () => {
    for (const [name, value] of LIVEKIT_VALUES) {
        it(`LiveKit, ${name}`, async () => {
            h.value = value;
            const read = await readCarrierConfig(ORG, 'livekit');
            const listed = carrierConfigOfRow('livekit', { organization_id: ORG, value });
            expect(listed).toStrictEqual(read);
        });
    }
    for (const [name, value] of STARCOMMS_VALUES) {
        it(`Star Comms, ${name}`, async () => {
            h.value = value;
            const read = await readCarrierConfig(ORG, 'starcomms');
            expect(carrierConfigOfRow('starcomms', { organization_id: ORG, value })).toStrictEqual(read);
        });
    }

    it('the cases cover all three answers and every reason', async () => {
        const seen = new Set<string>();
        for (const [, value] of LIVEKIT_VALUES) {
            const judged = carrierConfigOfRow('livekit', { organization_id: ORG, value });
            seen.add(judged.state === 'unreadable' ? `unreadable:${judged.why}` : judged.state);
        }
        expect([...seen].sort()).toEqual(['configured', 'unconfigured', 'unreadable:decrypt_failed', 'unreadable:malformed']);
    });

    it('no row, and a row that is not an object, as the read and the listing see them', async () => {
        h.hasRow = false;
        expect(await readCarrierConfig(ORG, 'livekit')).toStrictEqual({ state: 'unconfigured' });
        expect(carrierConfigOfRow('livekit', null)).toStrictEqual({ state: 'unconfigured' });
        expect(carrierConfigOfRow('livekit', undefined)).toStrictEqual({ state: 'unconfigured' });
        expect(carrierConfigOfRow('livekit', 'not a row')).toStrictEqual({ state: 'unreadable', why: 'malformed' });
        expect(carrierConfigOfRow('livekit', [{ value: { url: URL, apiKey: 'k', apiSecret: 's' } }])).toStrictEqual({ state: 'unreadable', why: 'malformed' });
    });

    it('a failed read is unreadable (read_failed), never unconfigured', async () => {
        h.fail = true;
        expect(await readCarrierConfig(ORG, 'livekit')).toStrictEqual({ state: 'unreadable', why: 'read_failed' });
    });

    it('the listing and the read name the same settings key', async () => {
        h.value = {};
        await readCarrierConfig(ORG, 'livekit');
        expect(h.reads[0].filters).toContainEqual(['key', CARRIER_SETTINGS_KEY.livekit]);
        expect(CARRIER_SETTINGS_KEY.livekit).toBe('radioConfig');
    });
});

describe('readLiveKitRooms: the listed row in place of its own read', () => {
    const answerOf = (r: Awaited<ReturnType<typeof readLiveKitRooms>>): unknown => (
        !r.configured ? { configured: false } : r.source === 'unavailable' ? { source: r.source, reason: r.reason } : { source: r.source, rooms: r.rooms }
    );

    for (const [name, value] of LIVEKIT_VALUES) {
        it(`${name}: the same answer, and no settings read for the listed row`, async () => {
            h.value = value;
            const own = await readLiveKitRooms(ORG);
            expect(h.reads).toHaveLength(1);
            const asked = h.listRooms;
            const fromListing = await readLiveKitRooms(ORG, { organizationId: ORG, row: { organization_id: ORG, value } });
            expect(h.reads).toHaveLength(1);
            expect(answerOf(fromListing)).toStrictEqual(answerOf(own));
            // LiveKit is asked exactly when the read path asked it.
            expect(h.listRooms - asked).toBe(asked);
        });
    }

    it('a row listed for another org is never used: the org reads its own', async () => {
        h.hasRow = false;
        const read = await readLiveKitRooms(ORG, { organizationId: OTHER, row: { organization_id: OTHER, value: { url: URL, apiKey: 'k', apiSecret: 's' } } });
        expect(read).toStrictEqual({ configured: false });
        expect(h.reads).toHaveLength(1);
        expect(h.reads[0].filters).toContainEqual(['organization_id', ORG]);
        expect(h.listRooms).toBe(0);
    });

    it('a missing org still throws before any read, listed row or not', async () => {
        await expect(readLiveKitRooms('', { organizationId: '', row: { value: {} } })).rejects.toThrow('organizationId is required');
        expect(h.reads).toHaveLength(0);
    });
});
