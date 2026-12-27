// This server's half of the connection to myrsi.org, against a stand-in that judges every message as myrsi.org does: the same shared
// file, the headers first, the signature, the time, then the body.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import type { LinkState } from '../lib/selfHostLink';

type Row = Record<string, unknown>;
interface Sent { url: string; act: string; id: string; time: number; body: string; headers: Record<string, string> }
const w = vi.hoisted(() => ({
    rows: {} as Record<string, unknown>, failRead: null as string | null, members: 7 as number | Error, counted: [] as unknown[][], order: [] as string[],
    lease: null as string | null, leaseAt: 0, leaseError: false, files: {} as Record<string, Uint8Array>, storeDown: false, asked: [] as string[],
    onRead: null as null | ((key: string) => void), closed: false, settingsRead: 0,
    sent: [] as unknown[], reply: null as null | ((s: unknown) => unknown), audit: [] as Record<string, unknown>[], log: [] as unknown[],
}));
// Its alliances have tests of their own (myrsiAlly*.test.ts). Here: whether they are told what happens to the connection
const allies = vi.hoisted(() => ({ paused: null as string | null, again: [] as boolean[], ended: 0, switched: [] as unknown[] }));
vi.mock('../lib/myrsiAlly/desk', () => ({ ALLY_SWITCHES: ['allies', 'requests'], allyDesk: async () => ({ paused: allies.paused }), switchAllies: async (...a: unknown[]) => { allies.switched.push(a); return true; } }));
vi.mock('../lib/myrsiAlly/leave', () => ({ connectedAgain: async (otherKey: boolean) => { allies.again.push(otherKey); }, endAllies: async () => { allies.ended += 1; } }));
vi.mock('../lib/supabaseServer', () => {
    const copy = <T,>(v: T): T => (v === undefined ? v : structuredClone(v));
    const same = (a: unknown, b: unknown): boolean => {
        const sorted = (v: unknown): unknown => (v !== null && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, x]) => [k, sorted(x)])) : v);
        return JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
    };
    const from = (table: string) => {
        const eq: Record<string, unknown> = {};
        let keys: string[] | null = null, was: string | null = null, op: 'read' | 'insert' | 'update' | 'delete' = 'read', put: Row = {}, one = false;
        const run = () => {
            if (table === 'users') return { data: { role_id: eq.id === 1 ? 'admin' : 'other' }, error: null };
            if (table !== 'settings') throw new Error(`nothing else is read: ${table}`);
            const key = String(eq.key ?? put.key);
            if (op === 'read') {
                w.settingsRead += 1;
                const wanted = keys ?? [key];
                for (const k of wanted) { w.order.push(`read ${k}`); w.onRead?.(k); }
                if (w.failRead !== null && wanted.includes(w.failRead)) return { data: null, error: { code: 'XX000' } };
                const found = wanted.filter((k) => k in w.rows).map((k) => ({ key: k, value: copy(w.rows[k]) }));
                return { data: one ? found[0] ?? null : found, error: null };
            }
            if (op === 'insert') {
                if (key in w.rows) return { data: null, error: { code: '23505' } };
                w.rows[key] = copy(put.value);
                return { data: null, error: null };
            }
            if (op === 'delete') { delete w.rows[key]; return { data: null, error: null }; }
            if (!(key in w.rows) || (was !== null && !same(w.rows[key], JSON.parse(was)))) return { data: [], error: null };
            w.rows[key] = copy(put.value);
            return { data: [{ key }], error: null };
        };
        const q: Record<string, unknown> = {
            select: () => q, is: () => q, limit: () => q, eq: (c: string, v: unknown) => { eq[c] = v; return q; }, in: (_c: string, v: string[]) => { keys = v; return q; },
            filter: (_c: string, _o: string, v: string) => { was = v; return q; },
            insert: (r: Row) => { op = 'insert'; put = r; return q; }, update: (r: Row) => { op = 'update'; put = r; return q; }, delete: () => { op = 'delete'; return q; },
            maybeSingle: () => { one = true; return q; },
            then: (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, no),
        };
        return q;
    };
    const rpc = async (name: string, a: { p_job_name: string; p_worker_id: string }) => {
        if (a.p_job_name !== 'myrsi-link:send') throw new Error(`another lease: ${a.p_job_name}`);
        if (w.leaseError) return { data: null, error: { code: 'XX000' } };
        if (name === 'release_cron_lock') { if (w.lease === a.p_worker_id) w.lease = null; return { data: null, error: null }; }
        if (w.lease !== null) return { data: false, error: null };
        w.lease = a.p_worker_id;
        w.leaseAt = Date.now();
        return { data: true, error: null };
    };
    const storage = { from: (bucket: string) => ({ download: async (key: string) => {
        w.asked.push(`${bucket}/${key}`);
        if (w.storeDown) return { data: null, error: { status: 500, statusCode: '500' } };
        const file = w.files[key];
        return file ? { data: new Blob([file as BlobPart]), error: null } : { data: null, error: { status: 400, statusCode: '404' } };
    } }) };
    return { supabase: { from, rpc, storage }, handleSupabaseError: () => undefined };
});
vi.mock('../lib/db/clearanceGrant', () => ({ holdsSystemAdminRole: async (_org: string, role: unknown) => role === 'admin' }));
vi.mock('../lib/db/organizations', () => ({ calculateMemberCount: async (...a: unknown[]) => { w.counted.push(a); w.order.push('count'); if (w.members instanceof Error) throw w.members; return w.members; } }));
vi.mock('../lib/db/platform', () => ({ getPlatformSettings: async () => (w.closed ? { maintenance_mode: true } : {}) }));
vi.mock('../lib/audit', async (real) => ({ ...(await real<typeof import('../lib/audit')>()), securityAudit: (f: Record<string, unknown>) => { w.audit.push(f); } }));
vi.mock('../lib/log', () => {
    const line = (...a: unknown[]) => { w.log.push(a); };
    const log = { info: line, warn: line, error: line, debug: line, child: () => log };
    return { log };
});
// myrsi.org itself: nothing leaves the test.
vi.mock('../lib/ssrfGuard', async (real) => ({
    ...(await real<typeof import('../lib/ssrfGuard')>()),
    safeShardFetch: async (url: string, o: { method: string; headers: Record<string, string>; body?: string; maxBytes: number; deadlineMs: number }) => {
        if (o.method !== 'POST' || o.maxBytes !== 4096 || o.deadlineMs > 25_000) throw new Error('not how a message is sent');
        const s = { url, act: url.replace('https://myrsi.org/api/link', '').replace('/', '') || 'state', id: o.headers['x-myrsi-link-id'], time: Number(o.headers['x-myrsi-link-time']), body: o.body ?? '', headers: o.headers };
        w.sent.push(s);
        w.order.push(`send ${s.act}`);
        return w.reply?.(s);
    },
}));

const { answerProof } = await import('../lib/myrsiLink/proof');
const { afterAnswer, isDue, linkMinute, nextSlot } = await import('../lib/myrsiLink/run');
const { buildState, inviteCodeOf } = await import('../lib/myrsiLink/state');
const { connectMyrsi, disconnectMyrsi, myrsiLink, sendMyrsi, switchMyrsi } = await import('../lib/myrsiLink/index');
const { MYRSI_LINK_ACTION_NAMES } = await import('../api/actions/myrsiLink');
const { CLIENT_DENIED_ACTIONS, fullPermissionMap } = await import('../api/services');
const { SAID_WORDS } = await import('../lib/myrsiLink/words');
const { decryptSecret } = await import('../lib/crypto');
const { THE_ORG_ID } = await import('../lib/installation');
const { LINK_CODES, LINK_EMPTY_BODY, LINK_LIMITS, readLinkConnect, readLinkState } = await import('../lib/selfHostLink');
const { linkServerId, linkSha256, linkSignatureHolds } = await import('../lib/selfHostLinkCheck');
type Connection = import('../lib/myrsiLink/store').Connection;

const ADMIN = 1, OTHER = 2;
const HOUR = 3_600_000;
const START = Date.UTC(2026, 11, 26, 12, 0, 0);
const CODE = 'c'.repeat(43);
const sent = w.sent as Sent[];
const link = () => w.rows.myrsiLink as Connection;
const states = () => sent.filter((s) => s.act === 'state');
const last = () => JSON.parse(states().at(-1)?.body ?? '{}') as LinkState;

/** myrsi.org: one server's row, and what it answers. `say` puts another answer in front. */
const there = { row: null as { publicKey: string; lastTime: number; stateAt: number; state: LinkState | null } | null, say: null as null | { status: number; body: string } | Error, card: 'none', proved: '', address: 'https://ops.example.org' };
const answer = (o: Row, status = 200) => ({ status, body: JSON.stringify({ link: 'myrsi-link-list-v1', ...o }) });
const no = (code: keyof typeof LINK_CODES) => answer({ ok: false, code }, LINK_CODES[code]);

function proof(): { status: number; body: string; cache: string } {
    const out = { status: 0, body: '', cache: '' };
    const res = { setHeader: (k: string, v: string) => { if (k === 'Cache-Control') out.cache = v; }, status: (s: number) => { out.status = s; return res; }, type: () => res, send: (b: string) => { out.body = b; } };
    answerProof({} as never, res as never);
    return out;
}
function judge(raw: unknown): unknown {
    const s = raw as Sent;
    expect(s.headers['content-length']).toBe(String(Buffer.byteLength(s.body)));
    expect(s.headers).not.toHaveProperty('transfer-encoding');
    expect(s.headers['content-type']).toBe(s.act === 'leave' ? undefined : 'application/json');
    expect(s.headers['x-myrsi-link-body']).toBe(s.act === 'leave' ? LINK_EMPTY_BODY : linkSha256(s.body));
    if (there.say) { if (there.say instanceof Error) throw there.say; return there.say; }
    const holds = (key: string) => linkServerId(key) === s.id && linkSignatureHolds(key, s.headers['x-myrsi-link-signature'], { act: s.act as 'state', baseDomain: 'myrsi.org', id: s.id, time: s.time, bodySha256: s.headers['x-myrsi-link-body'] });
    if (Math.abs(Date.now() - s.time) > LINK_LIMITS.clockMs) return no('clock');
    if (s.act === 'connect') {
        const m = readLinkConnect(JSON.parse(s.body));
        if (typeof m === 'string' || !holds(m.publicKey)) return no('shape');
        expect([m.code, m.address]).toEqual([CODE, there.address]);
        there.proved = proof().body;
        if (there.proved !== s.id) return no('other_server');
        there.row = { publicKey: m.publicKey, lastTime: s.time, stateAt: 0, state: null };
        return answer({ ok: true, account: 'jo.halloran' });
    }
    if (!there.row || !holds(there.row.publicKey)) return no('unknown');
    if (s.time <= there.row.lastTime) return no('clock');
    if (s.act === 'leave') { there.row = null; return answer({ ok: true }); }
    if (Date.now() - there.row.stateAt < LINK_LIMITS.gapMs) return no('slow_down');
    const state = readLinkState(JSON.parse(s.body));
    if (typeof state === 'string') return no(state);
    // What is sent is what is read there: nothing of it is dropped or changed on arrival
    expect(state).toEqual(JSON.parse(s.body));
    there.row = { ...there.row, lastTime: s.time, stateAt: Date.now(), state };
    return answer({ ok: true, card: there.card });
}

const doc = (text: string) => JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const logo = (name: string) => `https://abc.supabase.co/storage/v1/object/public/org-public-media/org/${THE_ORG_ID}/branding/${name}.webp`;
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
/** The next `n` minutes, one by one, as the server's own clock job calls them. */
async function minutes(n: number): Promise<void> { for (let i = 0; i < n; i += 1) { later(60_000); await linkMinute(); } }

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: START });
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('MYRSI_LINK', 'on');
    vi.stubEnv('MYRSI_LINK_TO', 'https://elsewhere.example.org');
    vi.stubEnv('APP_URL', 'https://ops.example.org/');
    vi.stubEnv('SECRETS_ENCRYPTION_KEY', 'a-key-for-the-tests-aaaaaaaaaaaaaaaa');
    Object.assign(w, { failRead: null, members: 7, lease: null, leaseError: false, files: {}, storeDown: false, onRead: null, closed: false, settingsRead: 0, reply: judge });
    for (const list of [w.counted, w.order, w.asked, w.sent, w.audit, w.log]) list.length = 0;
    w.rows = {
        brandingConfig: { name: 'Lyra Freight', iconUrl: 'https://pictures.example.org/logo.png' },
        publicPageConfig: { enabled: false, blurb: doc('We haul.'), tags: ['Cargo', 'Escort', 'Mining', 'Racing'], recruiting: 'Open', discordUrl: 'https://discord.gg/AbC123', rsiUrl: 'https://robertsspaceindustries.com/orgs/lyra', websiteUrl: 'https://lyra.example.org' },
    };
    Object.assign(there, { row: null, say: null, card: 'none', proved: '', address: 'https://ops.example.org' });
    Object.assign(allies, { paused: null, again: [], ended: 0, switched: [] });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

/** The next message is judged at once, and its answer waits until it is let go. */
function held(): { arrived: Promise<void>; go: () => void } {
    let go = (): void => undefined, here = (): void => undefined;
    const gate = new Promise<void>((r) => { go = r; }), arrived = new Promise<void>((r) => { here = r; });
    w.reply = async (s) => { w.reply = judge; const a = judge(s); here(); await gate; return a; };
    return { arrived, go };
}
/** The rows of the connection, as a backup keeps them. */
const backup = () => structuredClone({ myrsiLink: w.rows.myrsiLink, myrsiLinkKey: w.rows.myrsiLinkKey });
const restore = (b: ReturnType<typeof backup>) => { Object.assign(w.rows, structuredClone(b)); };
const nothingLeft = () => { expect([w.rows.myrsiLink, w.rows.myrsiLinkKey, there.row]).toEqual([undefined, undefined, null]); };

const connected = async () => { await connectMyrsi(ADMIN, CODE); later(61_000); };

describe('switched off', () => {
    it.each(['', 'off', 'true', 'ON-ish'])('MYRSI_LINK "%s": nothing is read, sent or answered', async (v) => {
        await connected();
        w.settingsRead = 0;
        sent.length = 0;
        vi.stubEnv('MYRSI_LINK', v);
        await minutes(6);
        expect([w.settingsRead, sent.length, proof().status]).toEqual([0, 0, 404]);
        expect(await myrsiLink(ADMIN)).toEqual({ mayChange: true, on: false, kept: true });
        // A test copy, where it is to be switched off, is not told to switch it on and disconnect
        vi.stubEnv('APP_URL', 'https://test.example.org');
        expect(await myrsiLink(ADMIN)).toEqual({ mayChange: true, on: false, kept: false });
        vi.stubEnv('APP_URL', 'https://ops.example.org');
        for (const act of [() => connectMyrsi(ADMIN, CODE), () => switchMyrsi(ADMIN, 'orgs', true), () => sendMyrsi(ADMIN), () => disconnectMyrsi(ADMIN)]) await expect(act()).rejects.toThrow('Set MYRSI_LINK to on');
        expect(sent).toHaveLength(0);
    });
    it('on, and never connected: the round asks once and sends nothing', async () => {
        await minutes(10);
        expect(sent).toHaveLength(0);
        expect(w.settingsRead).toBe(2);
    });
});

describe('who may', () => {
    it('the Admin role alone, whatever another role holds, and clients are kept out by their role', async () => {
        for (const act of [() => connectMyrsi(OTHER, CODE), () => switchMyrsi(OTHER, 'orgs', true), () => sendMyrsi(OTHER), () => disconnectMyrsi(OTHER)]) await expect(act()).rejects.toThrow('Admin role required.');
        expect(await myrsiLink(OTHER)).toEqual({ mayChange: false });
        expect(MYRSI_LINK_ACTION_NAMES).toHaveLength(5);
        for (const a of MYRSI_LINK_ACTION_NAMES) { expect(fullPermissionMap[a], a).toBe('admin:config:roles'); expect([...CLIENT_DENIED_ACTIONS], a).toContain(a); }
        expect(sent).toHaveLength(0);
    });
});

describe('connecting', () => {
    it('sends the code, the public key and the address, proves itself while it does, and starts with every switch off', async () => {
        expect(proof()).toEqual({ status: 404, body: 'Not found', cache: 'no-store' });
        const view = await connectMyrsi(ADMIN, ` ${CODE}\n`);
        expect(sent.map((s) => s.url)).toEqual(['https://myrsi.org/api/link/connect']);
        expect(Buffer.byteLength(sent[0].body)).toBeLessThan(LINK_LIMITS.connectBytes);
        expect(Object.keys(JSON.parse(sent[0].body) as Row)).toEqual(['v', 'code', 'publicKey', 'address']);
        expect(there.proved).toBe(sent[0].id);
        expect(proof().status).toBe(404);
        expect(view).toMatchObject({ offer: null, address: 'https://ops.example.org', connection: { account: 'jo.halloran', switches: { members: false, orgs: false, directory: false }, owed: null } });
        expect(view.preview).toEqual({ v: 1, members: null, orgs: false, directory: false, listing: null });
    });
    it('keeps the key in a row of its own, protected, and never shows, writes down or logs it, the code, the name or the address', async () => {
        const view = await connectMyrsi(ADMIN, CODE);
        const { keyEnc } = w.rows.myrsiLinkKey as { keyEnc: string };
        const key = decryptSecret(keyEnc);
        expect(keyEnc).not.toContain(key);
        expect(JSON.stringify([view, w.rows.myrsiLink])).not.toMatch(new RegExp(`${key.slice(0, 20)}|keyEnc|${CODE}`));
        await switchMyrsi(ADMIN, 'orgs', true);
        await disconnectMyrsi(ADMIN);
        expect(w.audit.map((a) => a.event)).toEqual(['myrsi_link.connected', 'myrsi_link.switched', 'myrsi_link.disconnected']);
        for (const a of w.audit) expect(a).toMatchObject({ actorUserId: ADMIN, organizationId: THE_ORG_ID });
        expect(JSON.stringify([w.audit, w.log])).not.toMatch(/example\.org|jo\.halloran|Lyra|cccccc|keyEnc/);
    });
    it('an answer that got lost strands nobody: the same key goes with the next try', async () => {
        w.reply = (s) => { judge(s); throw new Error('the line broke'); };
        await expect(connectMyrsi(ADMIN, CODE)).rejects.toThrow('Try again in a minute with the same code');
        expect([w.rows.myrsiLink, there.row !== null]).toEqual([undefined, true]);
        w.reply = judge;
        await connectMyrsi(ADMIN, CODE);
        expect(sent[1].id).toBe(sent[0].id);
    });
    it('a working connection stays as it is while a code is not taken', async () => {
        await connected();
        await switchMyrsi(ADMIN, 'orgs', true);
        const before = structuredClone([w.rows.myrsiLink, w.rows.myrsiLinkKey]);
        there.say = no('code');
        await expect(connectMyrsi(ADMIN, CODE)).rejects.toThrow('This code does not work');
        there.say = null;
        w.reply = () => { throw new Error('the line broke'); };
        await expect(connectMyrsi(ADMIN, CODE)).rejects.toThrow('Try again in a minute');
        expect([w.rows.myrsiLink, w.rows.myrsiLinkKey]).toEqual(before);
        expect([allies.again, allies.ended]).toEqual([[false], 0]);
    });
    it('Connect again at another address: the same key, the switches as they were, and they are told at once', async () => {
        await connected();
        await switchMyrsi(ADMIN, 'members', true);
        const id = link().id;
        vi.stubEnv('APP_URL', 'https://new.example.org');
        there.address = 'https://new.example.org';
        const view = await connectMyrsi(ADMIN, CODE);
        expect(sent.map((s) => s.act)).toEqual(['connect', 'state', 'connect', 'state']);
        expect(new Set(sent.map((s) => s.id))).toEqual(new Set([id]));
        expect(view).toMatchObject({ offer: null, connection: { address: 'https://new.example.org', switches: { members: true }, owed: null } });
        expect(last().members).toBe(7);
        expect([allies.again, allies.ended]).toEqual([[false, false], 0]);
    });
    it('two servers with one key: Connect again takes another, and the old one works until the new one is taken', async () => {
        await connected();
        const id = link().id;
        allies.paused = 'two_copies';
        w.reply = () => { throw new Error('the line broke'); };
        await expect(connectMyrsi(ADMIN, CODE)).rejects.toThrow('Try again in a minute');
        w.reply = judge;
        const tried = sent.at(-1)!.id;
        expect(tried).not.toBe(id);
        later(61_000);
        await sendMyrsi(ADMIN);
        expect([sent.at(-1)!.act, sent.at(-1)!.id]).toEqual(['state', id]);
        await connectMyrsi(ADMIN, CODE);
        expect([link().id, Object.keys(w.rows.myrsiLinkKey as Row)]).toEqual([tried, ['keyEnc']]);
        expect(allies.again).toEqual([false, true]);
        allies.paused = null;
        later(61_000);
        await sendMyrsi(ADMIN);
        expect([sent.at(-1)!.id, link().said?.what]).toEqual([tried, 'ok']);
    });
    it('the alliances have two switches of their own, and end with the connection', async () => {
        await connected();
        await switchMyrsi(ADMIN, 'allies', true);
        await switchMyrsi(ADMIN, 'requests', false);
        await expect(switchMyrsi(OTHER, 'allies', false)).rejects.toThrow();
        expect([allies.switched, states()]).toEqual([[['allies', true], ['requests', false]], []]);
        await disconnectMyrsi(ADMIN);
        expect(allies.ended).toBe(1);
    });
    it.each(['', 'short', `${CODE}x`, 7, null])('what is no code is not sent: %s', async (raw) => {
        await expect(connectMyrsi(ADMIN, raw)).rejects.toThrow('not a whole code');
        expect(sent).toHaveLength(0);
        expect(w.rows.myrsiLinkKey).toBeUndefined();
    });
    it.each(['', 'http://ops.example.org', 'https://ops.example.org:8443', 'https://ops.example.org/app', 'https://192.0.2.7', 'https://lyra.myrsi.org'])('an APP_URL of "%s" cannot be connected, whatever is saved in the database', async (url) => {
        vi.stubEnv('APP_URL', url);
        w.rows.systemConfig = { appUrl: 'https://saved.example.org' };
        await expect(connectMyrsi(ADMIN, CODE)).rejects.toThrow('APP_URL');
        expect(await myrsiLink(ADMIN)).toMatchObject({ address: null, offer: 'first' });
        expect(sent).toHaveLength(0);
    });
    it.each(['code', 'address', 'not_reached', 'other_server', 'full', 'busy', 'closed', 'clock', 'slow_down', 'try_again', 'update'] as const)('refused with "%s": said in its own words, and nothing is connected', async (code) => {
        there.say = no(code);
        const words = await connectMyrsi(ADMIN, CODE).then(() => '', (e: Error) => e.message);
        expect(words).toMatch(/^(?:[A-Z]|myrsi\.org )[^\u2014]{20,}\.$/);
        expect(w.rows.myrsiLink).toBeUndefined();
        expect(proof().status).toBe(404);
        // Nobody tries a code again but a person
        expect(words).not.toMatch(/on its own|by itself|goes out|keeps trying/);
        there.say = null;
        sent.length = 0;
        await minutes(24 * 60);
        expect(sent).toHaveLength(0);
    });
    it('waits for its turn: a message on its way, or a lease that cannot be read, sends nothing', async () => {
        w.lease = 'somebody';
        await expect(connectMyrsi(ADMIN, CODE)).rejects.toThrow('on its way');
        w.lease = null;
        w.leaseError = true;
        await expect(connectMyrsi(ADMIN, CODE)).rejects.toThrow('on its way');
        expect(sent).toHaveLength(0);
    });
});

describe('what is sent', () => {
    it('only what is switched on, and the preview is it to the letter', async () => {
        await connected();
        expect((await switchMyrsi(ADMIN, 'members', true)).preview).toEqual(last());
        expect(last()).toEqual({ v: 1, members: 7, orgs: false, directory: false, listing: null });
        expect(w.counted.every((a) => a[0] === THE_ORG_ID && a[1] === true)).toBe(true);
        expect(w.asked).toHaveLength(0);
        later(61_000);
        w.counted.length = 0;
        await switchMyrsi(ADMIN, 'members', false);
        expect(w.counted).toHaveLength(0);
        later(61_000);
        expect((await switchMyrsi(ADMIN, 'directory', true)).preview).toEqual(last());
        expect(last()).toEqual({
            v: 1, members: null, orgs: false, directory: true,
            listing: { name: 'Lyra Freight', description: 'We haul.', focusAreas: ['Cargo', 'Escort', 'Mining'], recruitment: 'Open', rsiOrgId: 'LYRA', discordInvite: 'AbC123', picture: null },
        });
    });
    it('the picture comes from this server\'s own file, small and still, and never from an address', async () => {
        const on = { members: false, orgs: true, directory: false };
        expect((await buildState(on)).state.listing?.picture).toBeNull();
        expect(w.asked).toHaveLength(0);
        // Hard to make small: noise, and with a camera's notes in it
        const noise = Buffer.from(Array.from({ length: 700 * 500 * 3 }, (_, i) => (i * 7919 + (i >> 3) * 104729) % 256));
        w.files[`org/${THE_ORG_ID}/branding/a.webp`] = await sharp(noise, { raw: { width: 700, height: 500, channels: 3 } }).withExif({ IFD0: { Copyright: 'somebody' } }).webp({ quality: 100 }).toBuffer();
        (w.rows.brandingConfig as Row).iconUrl = logo('a');
        const picture = Buffer.from((await buildState(on)).state.listing?.picture ?? '', 'base64');
        const meta = await sharp(picture).metadata();
        expect([meta.format, meta.width, meta.pages ?? 1, meta.exif]).toEqual(['webp', 128, 1, undefined]);
        expect(picture.length).toBeLessThanOrEqual(LINK_LIMITS.pictureBytes);
        for (const iconUrl of [logo('gone'), '/media/cross-swords.png', logo('b').replace(THE_ORG_ID, '00000000-0000-4000-8000-000000000002'), `org/${THE_ORG_ID}/wiki/private.webp`]) {
            (w.rows.brandingConfig as Row).iconUrl = iconUrl;
            expect((await buildState(on)).state.listing?.picture, iconUrl).toBeNull();
        }
        w.files[`org/${THE_ORG_ID}/branding/c.webp`] = Buffer.from('not a picture');
        (w.rows.brandingConfig as Row).iconUrl = logo('c');
        expect((await buildState(on)).state.listing?.picture).toBeNull();
        expect(w.asked.every((a) => a.startsWith(`org-public-media/org/${THE_ORG_ID}/`))).toBe(true);
    });
    it('any read that fails sends nothing at all, and says so', async () => {
        await connected();
        await switchMyrsi(ADMIN, 'members', true);
        later(61_000);
        await switchMyrsi(ADMIN, 'orgs', true);
        const before = sent.length;
        (w.rows.brandingConfig as Row).iconUrl = logo('new');
        for (const [name, breakIt, mend] of [
            ['the count', () => { w.members = new Error('no'); }, () => { w.members = 7; }],
            ['the branding', () => { w.failRead = 'brandingConfig'; }, () => { w.failRead = null; }],
            ['the picture', () => { w.storeDown = true; }, () => { w.storeDown = false; }],
        ] as const) {
            later(61_000);
            breakIt();
            const view = await sendMyrsi(ADMIN);
            expect(view.preview, name).toBeNull();
            expect(view.connection?.said?.what, name).toBe('unread');
            mend();
        }
        expect(sent).toHaveLength(before);
        // And it is tried again on its own
        await minutes(65);
        expect(sent).toHaveLength(before + 1);
        expect(link().said?.what).toBe('ok');
    });
    it('a Discord link that is no invite is left out', () => {
        expect(['https://discord.gg/AbC', 'https://discord.com/invite/AbC', 'https://www.discord.gg/AbC/', 'https://discord.com/channels/1/2', 'https://example.org/invite/AbC', ''].map(inviteCodeOf)).toEqual(['AbC', 'AbC', 'AbC', null, null, null]);
    });
});

describe('the time', () => {
    it('is taken before anything is read, and is later than the last one that was taken', async () => {
        await connected();
        await switchMyrsi(ADMIN, 'members', true);
        later(61_000);
        // Every read takes a second: the message still carries the time from before them
        w.onRead = () => { later(1_000); };
        const began = await sendMyrsi(ADMIN).then(() => states().at(-1)?.time ?? 0);
        w.onRead = null;
        expect(began).toBe(w.leaseAt);
        expect(Date.now() - began).toBeGreaterThan(2_000);
        // A clock set back a little after a message was taken
        vi.setSystemTime(link().okTime - 30_000);
        w.rows.myrsiLink = { ...link(), nextAt: 0 };
        there.row!.stateAt = 0;
        await disconnectMyrsi(ADMIN);
        expect(sent.at(-1)).toMatchObject({ act: 'leave' });
        expect(w.rows.myrsiLink).toBeUndefined();
    });
    it('one that was refused does not lock it out: only a taken one counts', async () => {
        await connected();
        const taken = link().okTime;
        const right = Date.now();
        later(48 * HOUR);
        there.say = no('clock');
        expect((await sendMyrsi(ADMIN)).connection?.said?.what).toBe('clock');
        expect(link().okTime).toBe(taken);
        vi.setSystemTime(right + 61_000);
        there.say = null;
        // The next message was put two days away by the wrong clock: it goes now all the same
        await minutes(5);
        expect(link().said?.what).toBe('ok');
    });
});

describe('the pace', () => {
    it('every eight hours at a time of its own, and never within the hour', () => {
        const id = linkSha256('one'), other = linkSha256('two');
        for (let h = 0; h < 30; h += 0.7) {
            const now = START + h * HOUR;
            const at = nextSlot(id, now);
            expect(at - now).toBeGreaterThanOrEqual(HOUR);
            expect(at - now).toBeLessThan(9 * HOUR);
            expect((nextSlot(id, at) - at) % (8 * HOUR)).toBe(0);
        }
        expect(nextSlot(id, START) % (8 * HOUR)).not.toBe(nextSlot(other, START) % (8 * HOUR));
    });
    it('three days of minutes send the state eight or nine times and look only every fifth', async () => {
        await connected();
        sent.length = 0;
        w.settingsRead = 0;
        await minutes(72 * 60);
        expect(states().length).toBeGreaterThanOrEqual(8);
        expect(states().length).toBeLessThanOrEqual(9);
        expect(w.settingsRead).toBeLessThan(72 * 12 + 60);
    });
    it('two at once send one', async () => {
        await connected();
        w.rows.myrsiLink = { ...link(), nextAt: 0 };
        const own = Math.floor(Date.now() / 60_000);
        await Promise.all(Array.from({ length: 5 }, (_, i) => [0, 1].map(() => linkMinute((own + i) * 60_000 + 1))).flat());
        expect(states()).toHaveLength(1);
    });
    it('the first switch right after a connect goes at once: there is no message yet to keep a minute from', async () => {
        await connectMyrsi(ADMIN, CODE);
        const view = await switchMyrsi(ADMIN, 'members', true);
        expect([states().length, view.connection?.owed, view.connection?.said?.what]).toEqual([1, null, 'ok']);
        expect((await switchMyrsi(ADMIN, 'orgs', true)).connection?.owed).toBe('change');
        expect(states()).toHaveLength(1);
    });
    it('two switches within a minute: the second goes when the minute is over', async () => {
        await connected();
        await switchMyrsi(ADMIN, 'members', true);
        const view = await switchMyrsi(ADMIN, 'orgs', true);
        expect(states()).toHaveLength(1);
        expect(view.connection?.owed).toBe('change');
        await vi.advanceTimersByTimeAsync(62_000);
        await vi.waitFor(() => { expect(states()).toHaveLength(2); });
        expect(last().orgs).toBe(true);
        await vi.waitFor(() => { expect(link().owed).toBeNull(); });
    });
});

describe('Send now within the minute', () => {
    it('is owed, and goes when the minute is over, on a closed site too: somebody pressed it', async () => {
        await connected();
        await switchMyrsi(ADMIN, 'members', true);
        w.closed = true;
        const { connection } = await sendMyrsi(ADMIN);
        expect(states()).toHaveLength(1);
        expect(connection).toMatchObject({ owed: 'change', said: { what: 'ok' } });
        expect(connection?.dueIn).toBeGreaterThan(55_000);
        expect(connection?.dueIn).toBeLessThan(62_000);
        await vi.advanceTimersByTimeAsync(62_000);
        await vi.waitFor(() => { expect(states()).toHaveLength(2); expect(link().owed).toBeNull(); });
    });
});

describe('taking back', () => {
    it('is owed until they say so: every few minutes, while the site is closed too, and then it is settled', async () => {
        await connected();
        await switchMyrsi(ADMIN, 'orgs', true);
        later(61_000);
        there.say = new Error('no line');
        expect((await switchMyrsi(ADMIN, 'orgs', false)).connection).toMatchObject({ owed: 'off', said: { what: 'unreachable' } });
        w.closed = true;
        sent.length = 0;
        await minutes(20);
        expect(sent).toHaveLength(4);
        there.say = null;
        await minutes(5);
        expect(link()).toMatchObject({ owed: null, said: { what: 'ok' } });
        expect(there.row?.state?.orgs).toBe(false);
        // Closed, with nothing to take back, it is quiet
        sent.length = 0;
        await minutes(20 * 60);
        expect(sent).toHaveLength(0);
    });
    it('after a day without an answer it is tried every hour', async () => {
        await connected();
        there.say = new Error('no line');
        await disconnectMyrsi(ADMIN);
        later(25 * HOUR);
        await minutes(5);
        sent.length = 0;
        await minutes(3 * 60);
        expect(sent.length).toBeGreaterThanOrEqual(2);
        expect(sent.length).toBeLessThanOrEqual(3);
    });
    it('stays owed when something else is switched on, and goes out on a closed site too; switched on again itself, nothing is taken back', async () => {
        await connected();
        await switchMyrsi(ADMIN, 'orgs', true);
        later(61_000);
        there.say = new Error('no line');
        await switchMyrsi(ADMIN, 'orgs', false);
        expect((await switchMyrsi(ADMIN, 'members', true)).connection?.owed).toBe('off');
        w.closed = true;
        there.say = null;
        await minutes(5);
        expect(there.row?.state).toMatchObject({ orgs: false, members: 7 });
        expect(link().owed).toBeNull();
        w.closed = false;
        later(61_000);
        there.say = new Error('no line');
        await switchMyrsi(ADMIN, 'members', false);
        expect((await switchMyrsi(ADMIN, 'members', true)).connection?.owed).toBe('change');
    });
    it.each(['Send now', 'the round'])('Disconnect while a message of %s is on its way: its answer does not settle the leave', async (whose) => {
        await connected();
        await switchMyrsi(ADMIN, 'orgs', true);
        later(61_000);
        const h = held();
        if (whose === 'the round') w.rows.myrsiLink = { ...link(), nextAt: 0 };
        const out = whose === 'the round' ? minutes(5) : sendMyrsi(ADMIN);
        await h.arrived;
        expect(await disconnectMyrsi(ADMIN)).toMatchObject({ gone: false, offer: 'leaving' });
        h.go();
        await out;
        // At once, without the round
        await vi.advanceTimersByTimeAsync(2_000);
        await vi.waitFor(nothingLeft);
        expect(sent.map((s) => s.act)).toEqual(['connect', 'state', 'state', 'leave']);
    });
    it('and the round takes it over when this process ends first, an answer of "not known here" too', async () => {
        await connected();
        const h = held();
        const out = sendMyrsi(ADMIN);
        await h.arrived;
        await disconnectMyrsi(ADMIN);
        h.go();
        await out;
        expect(link().owed).toBe('leave');
        await minutes(5);
        nothingLeft();
        const owed = { address: '', id: '', account: null, connectedAt: 1, switches: { members: false, orgs: false, directory: false }, back: [], rev: 2, okTime: 1, said: null, card: null, reason: null, unknown: 2, stopped: false, owed: 'leave' as const, owedSince: 1, nextAt: 0 };
        expect(afterAnswer(owed, { rev: 1, time: 1, id: linkSha256('x') }, { link: 'myrsi-link-list-v1', ok: false, code: 'unknown' }, START)).toMatchObject({ owed: 'leave', stopped: false });
    });
    it.each(['stopped', 'leaving'])('Disconnect while a new code is on its way (%s before it): the new connection leaves too', async (before) => {
        await connected();
        if (before === 'stopped') { there.row = null; await minutes(12 * 60); expect(link().stopped).toBe(true); }
        else { there.say = new Error('no line'); await disconnectMyrsi(ADMIN); there.say = null; }
        sent.length = 0;
        const h = held();
        const out = connectMyrsi(ADMIN, CODE);
        await h.arrived;
        expect((await disconnectMyrsi(ADMIN)).gone).toBe(false);
        h.go();
        expect((await out).offer).toBe('first');
        nothingLeft();
        expect(sent.map((s) => s.act)).toEqual(['connect', 'leave']);
    });
    it('Disconnect while a first code is on its way does not say that anything is gone', async () => {
        const h = held();
        const out = connectMyrsi(ADMIN, CODE);
        await h.arrived;
        await expect(disconnectMyrsi(ADMIN)).rejects.toThrow('Another message to myrsi.org is on its way');
        h.go();
        expect((await out).offer).toBeNull();
        expect((await disconnectMyrsi(ADMIN)).gone).toBe(true);
        nothingLeft();
    });
    it.each([500, 2_000, 6_000])('the minute is theirs: %d ms on the way there, and the next switch still settles in about a minute', async (way) => {
        await connected();
        w.reply = (s) => { w.reply = judge; later(way); return judge(s); };
        await switchMyrsi(ADMIN, 'orgs', true);
        later(3_000);
        await switchMyrsi(ADMIN, 'orgs', false);
        expect(link().owed).toBe('off');
        await vi.advanceTimersByTimeAsync(64_000);
        await vi.waitFor(() => expect(link().owed).toBeNull());
        expect(there.row?.state?.orgs).toBe(false);
        expect(sent.map((s) => s.act)).toEqual(['connect', 'state', 'state']);
    });
    it('told that it was too soon, what is owed goes again after a minute, without the round', async () => {
        await connected();
        there.say = no('slow_down');
        await switchMyrsi(ADMIN, 'orgs', true);
        expect(link()).toMatchObject({ owed: 'change', said: { what: 'slow_down' } });
        there.say = null;
        await vi.advanceTimersByTimeAsync(62_000);
        await vi.waitFor(() => expect(link().owed).toBeNull());
        expect(there.row?.state?.orgs).toBe(true);
    });
    it('an answer to the older message settles nothing newer', async () => {
        await connected();
        await switchMyrsi(ADMIN, 'orgs', true);
        later(61_000);
        const h = held();
        const out = sendMyrsi(ADMIN);
        await h.arrived;
        await switchMyrsi(ADMIN, 'orgs', false);
        h.go();
        await out;
        expect(last().orgs).toBe(true);
        expect(link()).toMatchObject({ owed: 'off', switches: { orgs: false } });
        await minutes(6);
        expect(last().orgs).toBe(false);
        expect(link().owed).toBeNull();
    });
    it('Disconnect: a message with no body, everything here gone, and nothing more is sent', async () => {
        await connected();
        expect(await disconnectMyrsi(ADMIN)).toEqual({ mayChange: true, on: true, kept: false, address: 'https://ops.example.org', offer: 'first', gone: true });
        expect(sent.at(-1)).toMatchObject({ url: 'https://myrsi.org/api/link/leave', body: '' });
        expect(sent.at(-1)?.headers['content-length']).toBe('0');
        expect([w.rows.myrsiLink, w.rows.myrsiLinkKey, there.row]).toEqual([undefined, undefined, null]);
        sent.length = 0;
        await minutes(600);
        expect(sent).toHaveLength(0);
    });
    it('Disconnect right after another message does not wait for the minute, and "not known here" confirms it', async () => {
        await connectMyrsi(ADMIN, CODE);
        there.row = null;
        expect((await disconnectMyrsi(ADMIN)).gone).toBe(true);
        expect(sent.map((s) => s.act)).toEqual(['connect', 'leave']);
    });
    it('not confirmed: the key stays, nothing but the leave goes out, and a new code ends it', async () => {
        await connected();
        await switchMyrsi(ADMIN, 'members', true);
        there.say = { status: 502, body: '<html>' };
        const view = await disconnectMyrsi(ADMIN);
        expect(view).toMatchObject({ gone: false, kept: true, offer: 'leaving', connection: { owed: 'leave' } });
        expect(w.rows.myrsiLinkKey).toBeDefined();
        await expect(switchMyrsi(ADMIN, 'orgs', true)).rejects.toThrow('not connected');
        sent.length = 0;
        await minutes(15);
        expect(sent.map((s) => s.act)).toEqual(['leave', 'leave', 'leave']);
        there.say = null;
        expect((await connectMyrsi(ADMIN, CODE)).connection).toMatchObject({ owed: null, switches: { members: false } });
        sent.length = 0;
        await minutes(15);
        expect(sent).toHaveLength(0);
    });
});

describe('a copy of this server at another address', () => {
    const elsewhere = () => { vi.stubEnv('APP_URL', 'https://test.example.org'); sent.length = 0; };
    it('says nothing on its own, and a person can only Disconnect there', async () => {
        await connected();
        await switchMyrsi(ADMIN, 'members', true);
        later(61_000);
        await switchMyrsi(ADMIN, 'orgs', true);
        elsewhere();
        await minutes(30 * 60);
        expect((await myrsiLink(ADMIN)).preview).toBeNull();
        await expect(sendMyrsi(ADMIN)).rejects.toThrow('address');
        // A switch off would send this copy's own card and count along
        for (const [which, on] of [['directory', true], ['members', false]] as const) await expect(switchMyrsi(ADMIN, which, on)).rejects.toThrow('address');
        expect(sent).toHaveLength(0);
        expect((await disconnectMyrsi(ADMIN)).gone).toBe(true);
        expect(sent.map((s) => s.act)).toEqual(['leave']);
    });
    it('a leave that was owed when it was copied is not sent from there, nor one pressed there again and again', async () => {
        await connected();
        there.say = new Error('no line');
        await disconnectMyrsi(ADMIN);
        const copy = backup();
        there.say = null;
        await connectMyrsi(ADMIN, CODE);
        restore(copy);
        elsewhere();
        await minutes(30 * 60);
        expect([sent.length, there.row !== null]).toEqual([0, true]);
        there.say = new Error('no line');
        await disconnectMyrsi(ADMIN);
        await minutes(60);
        expect(sent).toHaveLength(1);
        // Back at its own address it is tried again
        vi.stubEnv('APP_URL', 'https://ops.example.org');
        there.say = null;
        await minutes(5);
        expect(w.rows.myrsiLink).toBeUndefined();
    });
    it('nor something that was owed when it was copied', async () => {
        await connected();
        await switchMyrsi(ADMIN, 'members', true);
        later(61_000);
        await switchMyrsi(ADMIN, 'orgs', true);
        there.say = new Error('no line');
        await switchMyrsi(ADMIN, 'members', false);
        there.say = null;
        (w.rows.brandingConfig as Row).name = 'Test copy, do not show';
        elsewhere();
        await minutes(30 * 60);
        expect(sent).toHaveLength(0);
        expect(there.row?.state?.listing?.name).toBe('Lyra Freight');
    });
});

describe('the answers', () => {
    const base: Connection = { address: 'https://ops.example.org', id: linkSha256('x'), account: null, connectedAt: 1, switches: { members: true, orgs: false, directory: false }, back: [], rev: 3, okTime: 5, said: null, card: null, reason: null, unknown: 0, stopped: false, owed: 'change', owedSince: 1, nextAt: 0 };
    const msg = { rev: 3, time: 9, id: linkSha256('x') };
    const refused = (code: keyof typeof LINK_CODES) => ({ link: 'myrsi-link-list-v1', ok: false, code }) as const;

    it('three "not known here" in a row stop it; no other answer counts, and one of theirs starts the count again', () => {
        let c = base;
        for (const a of [refused('unknown'), refused('unknown'), refused('slow_down'), refused('unknown'), null, refused('unknown')]) c = afterAnswer(c, msg, a, START);
        expect([c.unknown, c.stopped]).toEqual([2, false]);
        c = afterAnswer(c, msg, refused('unknown'), START);
        expect([c.unknown, c.stopped, c.owed]).toEqual([3, true, null]);
        expect(isDue(c, START + 100 * HOUR, false)).toBe(false);
        for (const code of ['clock', 'slow_down', 'closed', 'update', 'shape', 'try_again'] as const) {
            let d = base;
            for (let i = 0; i < 5; i += 1) d = afterAnswer(d, msg, refused(code), START);
            expect(d.stopped, code).toBe(false);
        }
    });
    it('stopped, it offers a new code, and that code connects again', async () => {
        await connected();
        there.row = null;
        await minutes(12 * 60);
        expect(link().stopped).toBe(true);
        expect(states()).toHaveLength(3);
        expect(await myrsiLink(ADMIN)).toMatchObject({ offer: 'stopped' });
        await expect(sendMyrsi(ADMIN)).rejects.toThrow('not connected');
        expect(await connectMyrsi(ADMIN, CODE)).toMatchObject({ offer: null });
        expect(link()).toMatchObject({ stopped: false, unknown: 0 });
    });
    it('stopped, Disconnect only clears what is here: they have said that it is gone there', async () => {
        await connected();
        there.row = null;
        await minutes(12 * 60);
        sent.length = 0;
        there.say = new Error('no line');
        expect(await disconnectMyrsi(ADMIN)).toMatchObject({ gone: true, kept: false, offer: 'first' });
        nothingLeft();
        expect(sent).toHaveLength(0);
    });
    it('connected again after that, it has a new key, and an old backup speaks for nobody', async () => {
        await connected();
        const old = backup(), first = sent[0].id;
        there.row = null;
        await minutes(12 * 60);
        // The answer to the first try is lost: the second goes with the same new key
        w.reply = (s) => { judge(s); throw new Error('the line broke'); };
        await expect(connectMyrsi(ADMIN, CODE)).rejects.toThrow('same code');
        w.reply = judge;
        await connectMyrsi(ADMIN, CODE);
        const [a, b] = sent.filter((s) => s.act === 'connect').slice(-2).map((s) => s.id);
        expect(a).toBe(b);
        expect(a).not.toBe(first);
        restore(old);
        await disconnectMyrsi(ADMIN);
        expect(sent.at(-1)).toMatchObject({ act: 'leave', id: first });
        expect(there.row).not.toBeNull();
    });
    it('the card\'s state is kept with its reason', async () => {
        await connected();
        there.say = answer({ ok: true, card: 'refused', reason: 'link', more: 'ignored' });
        expect((await switchMyrsi(ADMIN, 'orgs', true)).connection).toMatchObject({ card: 'refused', reason: 'link', owed: null });
    });
    it.each([
        ['a page', { status: 200, body: '<html>ok</html>' }], ['another service', { status: 403, body: '{"error":"forbidden"}' }], ['ok under another status', answer({ ok: true }, 502)],
        ['a refusal under another status', answer({ ok: false, code: 'unknown' }, 200)], ['a code nobody knows', answer({ ok: false, code: 'erase' }, 403)], ['no line', new Error('gone')],
    ] as const)('%s is no answer of theirs', async (_what, said) => {
        await connected();
        const was = link();
        there.say = said;
        for (let i = 0; i < 4; i += 1) { later(61_000); await sendMyrsi(ADMIN); }
        expect(link()).toMatchObject({ said: { what: 'unreachable' }, unknown: 0, stopped: false, okTime: was.okTime });
    });
    it('every answer there can be has plain words', () => {
        for (const code of ['ok', 'unreachable', 'unread', ...Object.keys(LINK_CODES)] as (keyof typeof SAID_WORDS)[]) expect(SAID_WORDS[code], code).toMatch(/^(?:[A-Z]|myrsi\.org )[^\u2014]{20,}\.$/);
    });
});

describe('the key', () => {
    it('one that cannot be opened sends nothing and offers a new code, which makes a new one', async () => {
        await connected();
        const first = sent[0].id;
        vi.stubEnv('SECRETS_ENCRYPTION_KEY', 'another-key-bbbbbbbbbbbbbbbbbbbbbbbbbb');
        sent.length = 0;
        await minutes(20 * 60);
        expect(sent).toHaveLength(0);
        expect(await myrsiLink(ADMIN)).toMatchObject({ offer: 'key' });
        await expect(switchMyrsi(ADMIN, 'orgs', true)).rejects.toThrow('cannot be opened');
        expect(await connectMyrsi(ADMIN, CODE)).toMatchObject({ offer: null });
        expect(sent[0].id).not.toBe(first);
    });
    it.each([['unreachable', new Error('no line'), 'could not be reached'], ['a code that has run out', no('code'), 'does not work']] as const)('a first try that fails (%s) leaves the way open, and nothing is called confirmed', async (_what, said, words) => {
        await connected();
        await switchMyrsi(ADMIN, 'orgs', true);
        const first = sent[0].id;
        const { publicKey } = there.row!;
        vi.stubEnv('SECRETS_ENCRYPTION_KEY', 'another-key-bbbbbbbbbbbbbbbbbbbbbbbbbb');
        there.say = said;
        await expect(connectMyrsi(ADMIN, CODE)).rejects.toThrow(words);
        there.say = null;
        expect(await myrsiLink(ADMIN)).toMatchObject({ offer: 'gone' });
        await expect(switchMyrsi(ADMIN, 'orgs', false)).rejects.toThrow('Connect again');
        const tried = sent.length;
        await minutes(20 * 60);
        expect(sent).toHaveLength(tried);
        const here = backup();
        // Disconnect cannot tell them, and says so
        expect(await disconnectMyrsi(ADMIN)).toMatchObject({ gone: false, kept: false, offer: 'first' });
        expect([sent.length, there.row?.publicKey]).toEqual([tried, publicKey]);
        restore(here);
        expect(await connectMyrsi(ADMIN, CODE)).toMatchObject({ offer: null });
        expect(sent.at(-1)?.id).toBe(sent[tried - 1].id);
        expect(sent.at(-1)?.id).not.toBe(first);
        later(61_000);
        expect((await switchMyrsi(ADMIN, 'members', true)).connection?.said?.what).toBe('ok');
    });
    it('without it, Disconnect clears what is here and says that they could not be told', async () => {
        await connected();
        vi.stubEnv('SECRETS_ENCRYPTION_KEY', 'another-key-bbbbbbbbbbbbbbbbbbbbbbbbbb');
        expect(await disconnectMyrsi(ADMIN)).toMatchObject({ gone: false, kept: false, offer: 'first' });
        expect([w.rows.myrsiLink, w.rows.myrsiLinkKey]).toEqual([undefined, undefined]);
    });
});

describe('in the running server', () => {
    it('the one answer stands behind its own limit and ahead of every body reader, and the round runs beside the catch-up, in a close too', () => {
        const server = readFileSync('server.ts', 'utf8').replaceAll('\r\n', '\n');
        const door = server.indexOf("app.get('/api/myrsi-link', myrsiProofLimiter, answerProof);");
        expect(door).toBeGreaterThan(0);
        expect(door).toBeLessThan(server.indexOf('app.use(bodyRoom('));
        expect(server).toContain('scheduleHeldJobsCatchUp(async () => { await Promise.all([linkMinute(), allyMinute()]); });');
    });
});

describe('where it goes', () => {
    it('to myrsi.org in production, whatever the settings say', async () => {
        await connected();
        expect(sent.map((s) => new URL(s.url).origin)).toEqual(['https://myrsi.org']);
    });
    it('to a developer\'s own stand-in only outside production', async () => {
        vi.stubEnv('NODE_ENV', 'development');
        w.reply = () => no('busy');
        await expect(connectMyrsi(ADMIN, CODE)).rejects.toThrow('another server');
        expect(sent.map((s) => s.url)).toEqual(['https://elsewhere.example.org/api/link/connect']);
    });
});
