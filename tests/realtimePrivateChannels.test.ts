// The keyless browser, the server half: every org signal leaves through ONE transport (lib/db/realtimePublish.ts), and
// that transport hands it to the live relay's hub (lib/live/hub.ts) and nothing else: no POST to Supabase Realtime, no
// channel, and no read.
//
// The REAL transport runs here with `fetch` mocked (and the shared test sink tests/setup.ts installs unmocked), so what
// is asserted is what production does.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.unmock('../lib/db/realtimePublish.js');

const h = vi.hoisted(() => {
    const logs: Array<{ level: string; msg: string; fields?: Record<string, unknown> }> = [];
    const mk = (): Record<string, unknown> => ({
        debug: (msg: string, fields?: Record<string, unknown>) => logs.push({ level: 'debug', msg, fields }),
        info: (msg: string, fields?: Record<string, unknown>) => logs.push({ level: 'info', msg, fields }),
        warn: (msg: string, fields?: Record<string, unknown>) => logs.push({ level: 'warn', msg, fields }),
        error: (msg: string, fields?: Record<string, unknown>) => logs.push({ level: 'error', msg, fields }),
        child: () => mk(),
    });
    return {
        reads: [] as string[],
        httpSends: [] as Array<{ channel: string; event: string; payload: unknown }>,
        logs,
        logger: mk(),
    };
});

vi.mock('../lib/log.js', () => ({ log: h.logger, refreshLogLevel: () => undefined }));
vi.mock('../lib/supabaseServer.js', () => {
    // Any read answers the old switch's word, so a transport that consulted it again would be seen here.
    const read = () => {
        const c: Record<string, unknown> = {};
        for (const m of ['select', 'eq', 'abortSignal']) c[m] = () => c;
        c.maybeSingle = async () => ({ data: { value: 'public' }, error: null });
        return c;
    };
    return {
        supabase: {
            from: (table: string) => {
                h.reads.push(table);
                return read();
            },
            channel: (name: string) => {
                h.httpSends.push({ channel: name, event: '(channel)', payload: null });
                return { httpSend: async () => ({ success: true }) };
            },
            removeChannel: () => undefined,
        },
        handleSupabaseError: () => undefined,
    };
});

import { broadcastToOrg } from '../lib/db/common';
import { publishOrgSignal } from '../lib/db/realtimePublish';
import { liveHub } from '../lib/live/hub';

const ORG = '1d827e76-072d-43ef-8c6d-21a93360cfaa';
const KEY = 'sb_secret_test_server_key_value';
const URL_BASE = 'https://clone.supabase.co';

let fetchMock: ReturnType<typeof vi.fn>;
let envUrl: string | undefined;
let envKey: string | undefined;

let published: Array<[topic: string, event: string, payload: Record<string, unknown>]>;

beforeEach(() => {
    envUrl = process.env.SUPABASE_URL;
    envKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.SUPABASE_URL = URL_BASE;
    process.env.SUPABASE_SERVICE_ROLE_KEY = KEY;
    h.reads.length = 0;
    h.httpSends.length = 0;
    h.logs.length = 0;
    fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    published = [];
    vi.spyOn(liveHub, 'publish').mockImplementation((topic: string, event: string, payload: Record<string, unknown> = {}) => { published.push([topic, event, payload]); });
});
afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    process.env.SUPABASE_URL = envUrl;
    process.env.SUPABASE_SERVICE_ROLE_KEY = envKey;
});

describe('an org signal goes to the live hub, and nothing leaves for Supabase', () => {
    for (const [event, topic, payload] of [['request_update', `db-changes-${ORG}`, { requestId: 'SR-42' }], ['hr_update', `db-staff-${ORG}`, { id: 42 }]] as const) {
        it(`${event}: handed to the hub on ${topic.slice(0, 10)}…, no POST, no channel, no read`, async () => {
            await broadcastToOrg(ORG, event, payload);
            expect(published).toEqual([[topic, event, payload]]);
            expect(fetchMock).not.toHaveBeenCalled();
            expect(h.httpSends).toEqual([]);
            expect(h.reads).toEqual([]);
        });
    }

    it('a non-uuid org topic is refused and logged in the transport, never handed on', async () => {
        await broadcastToOrg('org-a', 'request_update', { id: 1 });
        await publishOrgSignal(`db-changes-${ORG.toUpperCase()}`, 'request_update', { id: 1 });
        await publishOrgSignal(`db-changes-${ORG}x`, 'request_update', { id: 1 });
        await publishOrgSignal(`op-board:${ORG}`, 'request_update', { id: 1 });
        expect(published).toEqual([]);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(h.logs.filter((l) => l.level === 'error' && l.msg.startsWith('org signal refused'))).toHaveLength(4);
    });

    it('a hub that throws is one warn line and never reaches the mutation', async () => {
        vi.mocked(liveHub.publish).mockImplementationOnce(() => { throw new TypeError('boom'); });
        await expect(broadcastToOrg(ORG, 'request_update', { id: 1 })).resolves.toBeUndefined();
        expect(h.logs.filter((l) => l.level === 'warn' && l.msg === 'org signal not handed to the live hub').map((l) => l.fields?.reason)).toEqual(['TypeError']);
        const logged = JSON.stringify(h.logs);
        expect(logged).not.toContain(KEY);
    });
});
