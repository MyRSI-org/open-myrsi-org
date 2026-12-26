// The start-up gate and the browser setup, over HTTP: which state is said for what is found, what each act needs before it, and that
// the app opens by itself and not before. The database behind it is played here; tool/start-proof in the build repo runs a real one.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Reading } from '../lib/setup/probe';
import type { RunAnswer } from '../lib/setup/databaseDoor';
import type { FirstStartOutcome } from '../lib/setup/firstStart';

vi.unmock('../lib/setup/startUp.js');
const w = vi.hoisted(() => ({
    read: null as unknown as Reading, door: false as boolean | null, answer: { ok: true } as RunAnswer, runs: [] as string[], hold: null as Promise<void> | null,
    first: [] as FirstStartOutcome[], agreements: [] as Array<Record<string, unknown>>, boots: [] as Array<string | null>, admins: new Set<number>(), keys: true, printed: [] as string[], voiceReads: 0, lines: [] as string[],
}));
const EMPTY: Reading = { found: 'empty', cameFrom: null, firstStart: null, licence: null, notes: [] };
vi.mock('../lib/liveKitAddress.js', () => ({ rememberSavedLiveKit: () => { w.voiceReads += 1; } }));
vi.mock('../lib/log.js', async (original) => {
    const real = await original<typeof import('../lib/log')>();
    const write = (level: string) => (message: string, fields?: unknown) => { w.lines.push(`${level} ${message} ${JSON.stringify(fields ?? {})}`); };
    const log = { ...real.log, info: write('info'), warn: write('warn'), error: write('error'), debug: () => undefined, child: () => log };
    return { ...real, log };
});
vi.mock('../lib/setup/probe.js', () => ({ readDatabase: async () => w.read, newTablesAnswer: async () => true }));
vi.mock('../lib/setup/databaseDoor.js', () => ({
    doorAnswers: async () => w.door, runIsGoing: async () => false, sendFile: async () => ({ ok: true }),
    runFile: async (kind: string, rehearse: boolean) => {
        w.runs.push(`${kind}${rehearse ? ' check' : ''}`);
        if (w.hold) await w.hold;
        if (!rehearse && w.answer.ok) w.read = { ...w.read, found: 'v16', cameFrom: kind === 'upgrade' ? '15.8.0-open' : null };
        return w.answer;
    },
}));
vi.mock('../lib/setup/who.js', () => {
    class CouldNotTell extends Error {}
    return {
        CouldNotTell, discordKeys: async () => (w.keys ? { clientId: 'c', clientSecret: 's' } : null),
        discordSignInAddress: (_id: string, redirect: string, state: string) => `https://discord.com/x?${new URLSearchParams({ redirect_uri: redirect, state })}`,
        discordAccount: async (code: string) => code,
        activeAdmin: async (q: { discordId?: string; userId?: number }) => { const id = q.userId ?? Number(q.discordId); return w.admins.has(id) ? { userId: id, name: 'Ada' } : null; },
    };
});
vi.mock('../lib/setup/firstStart.js', () => ({ runFirstStart: async () => w.first.shift() ?? { open: true, later: false } }));
vi.mock('../lib/firstBoot.js', () => ({ newSetupCode: () => 'SETUP-0A1B2C3D4E5F6071', printSetupCode: (c: string) => { w.printed.push(c); }, runFirstBoot: async (c: string | null) => { w.boots.push(c); return 'code'; } }));
vi.mock('../lib/catalogueLists.js', () => ({ fetchEmptyLists: async () => undefined }));
vi.mock('../lib/setup/safetyCopy.js', () => ({ startSafetyCopySweep: () => undefined }));
vi.mock('../lib/setup/licence.js', async (original) => ({
    ...(await original<typeof import('../lib/setup/licence')>()),
    recordAgreement: async (a: Record<string, unknown>) => { w.agreements.push(a); w.read = { ...w.read, licence: a }; },
}));
vi.mock('../lib/supabaseServer', () => ({ supabase: { from: () => { throw new Error('nothing here may touch the database'); } }, handleSupabaseError: () => undefined }));

const { startGate, whenOpen, isOpen, openNow } = await import('../lib/start');
const { startUp, look, _resetSetup } = await import('../lib/setup/startUp');
const { _resetAllowance } = await import('../lib/setup/door');
const { licenceText } = await import('../lib/setup/files');

let server: http.Server;
let gate: ReturnType<typeof express>;
let base = '';
let cookies = new Map<string, string>();
interface Answer { status: number; text: string; json: Record<string, any>; headers: http.IncomingHttpHeaders }
function ask(path: string, body?: unknown, headers: Record<string, string | null> = {}): Promise<Answer> {
    const text = body === undefined ? undefined : JSON.stringify(body);
    const h: Record<string, string | null> = { ...(text === undefined ? {} : { 'content-type': 'application/json', origin: base, 'x-myrsi-setup': '1' }), cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; '), ...headers };
    return new Promise((ok, no) => {
        const r = http.request(base + path, { method: text === undefined ? 'GET' : 'POST', headers: Object.fromEntries(Object.entries(h).filter(([, v]) => v !== null)) as Record<string, string> }, (res) => {
            let t = '';
            res.setEncoding('utf8').on('data', (d: string) => { t += d; }).on('end', () => {
                for (const c of res.headers['set-cookie'] ?? []) { const [pair] = c.split(';'); const at = pair.indexOf('='); if (/Max-Age=0/.test(c)) cookies.delete(pair.slice(0, at)); else cookies.set(pair.slice(0, at), pair.slice(at + 1)); }
                let json = {}; try { json = JSON.parse(t); } catch { /* a page */ }
                ok({ status: res.statusCode ?? 0, text: t, json, headers: res.headers });
            });
        });
        r.on('error', no).end(text);
    });
}
const state = async () => (await ask('/setup/state')).json;
const until = async (test: () => boolean | Promise<boolean>) => { for (let i = 0; i < 200 && !(await test()); i += 1) await new Promise((r) => { setTimeout(r, 10); }); expect(await test()).toBe(true); };

beforeEach(async () => {
    vi.stubEnv('APP_URL', 'http://localhost:3000');
    Object.assign(w, { read: EMPTY, door: false, answer: { ok: true }, runs: [], hold: null, first: [], agreements: [], boots: [], admins: new Set([1]), keys: true, printed: [], voiceReads: 0, lines: [] });
    cookies = new Map();
    _resetSetup(); _resetAllowance();
    const app = express();
    gate = app;
    app.get('/healthz', (_q, r) => { r.send('ok'); });
    app.use((_q, r, next) => { r.locals.cspNonce = 'bm9uY2U='; next(); });
    app.use(startGate);
    app.use((_q, r) => { r.json({ app: true }); });
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => { server.once('listening', r); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    startUp();
});
afterEach(async () => { _resetSetup(); openNow(); await new Promise((r) => { server.close(r); }); vi.unstubAllEnvs(); });

const agree = () => ask('/setup/agree', { agree: true, text: licenceText().sha256 });
const signIn = async (id: number) => { const go = await ask('/setup/sign-in', {}); return ask('/setup/signed-in', { code: String(id), state: new URL(go.json.go).searchParams.get('state') }); };

describe('what is found, and what a visitor gets', () => {
    it.each([['unreadable', { ...EMPTY, found: 'unreadable' }], ['empty', EMPTY], ['upgrade', { ...EMPTY, found: 'upgrade' }]] as Array<[string, Reading]>)('%s: healthy, every API 503 in words, one page, no job', async (name, read) => {
        w.read = read;
        const job = vi.fn(); whenOpen(job);
        await look();
        expect((await state()).state).toBe(name);
        expect((await ask('/healthz')).status).toBe(200);
        for (const p of ['/api', '/api/query?target=initial-state', '/api/live']) { const r = await ask(p); expect(r.status).toBe(503); expect(r.json.message).toMatch(/not ready yet/); }
        expect((await ask('/api/services', {})).status).toBe(503);
        const page = await ask('/anything/at/all');
        expect(page.status).toBe(503); expect(page.text).toContain('<script nonce="bm9uY2U=">');
        expect(isOpen()).toBe(false); expect(job).not.toHaveBeenCalled(); expect(w.runs).toEqual([]);
    });
    it('finishing says which part is stuck, tries again, and opens by itself; the jobs start then and once', async () => {
        const job = vi.fn(); whenOpen(job);
        w.read = { ...EMPTY, found: 'v16', cameFrom: '15.8.0-open', licence: { at: 'x', textSha256: 'y' } };
        w.first = [{ open: false, busy: false, failed: 'Who can open each external link' }];
        await look();
        expect(await state()).toMatchObject({ state: 'finishing', stuck: 'This part did not finish: Who can open each external link.' });
        expect((await ask('/api/services', {})).status).toBe(503); expect(job).not.toHaveBeenCalled();
        await look();
        expect((await state()).state).toBe('ready'); expect((await ask('/')).json).toEqual({ app: true }); expect(job).toHaveBeenCalledTimes(1);
        await look(); expect(job).toHaveBeenCalledTimes(1);
    });
    it('an unreadable database is one line in the log, which says what to check, however often it is tried', async () => {
        w.read = { ...EMPTY, found: 'unreadable' };
        await look(); await look(); await look();
        const told = w.lines.filter((l) => l.startsWith('error '));
        expect(told).toHaveLength(1);
        expect(told[0]).toMatch(/the database cannot be read\. Check SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY/);
        expect(told[0]).toMatch(/ \{\}$/);
    });
    it('opens at once where everything was done before, and prints no code', async () => {
        w.read = { ...EMPTY, found: 'v16', licence: { at: 'x', textSha256: 'y' } };
        await look();
        expect(isOpen()).toBe(true); expect(w.boots).toEqual([null]); expect(w.printed).toEqual([]); expect(w.voiceReads).toBe(1);
        for (const p of ['/setup/licence', '/setup/setup.sql']) expect((await ask(p)).json, p).toEqual({ app: true });
        expect((await ask('/setup/code', { code: 'SETUP-0A1B2C3D4E5F6071' })).json).toEqual({ app: true }); expect(cookies.size).toBe(0);
    });
});

describe('a key that is too easy to guess', () => {
    beforeEach(() => { vi.stubEnv('NODE_ENV', 'production'); vi.stubEnv('JWT_SECRET', 'eighteen-characters'); vi.stubEnv('SECRETS_ENCRYPTION_KEY', 'a'.repeat(40)); w.door = true; });
    it('holds a new install before anything is written, names the settings and never their values, and lets go once they are good', async () => {
        await look();
        expect(await state()).toMatchObject({ state: 'empty', weakKeys: ['JWT_SECRET', 'SECRETS_ENCRYPTION_KEY'] });
        expect((await ask('/setup/code', { code: 'SETUP-0A1B2C3D4E5F6071' })).status).toBe(409);
        expect(w.printed).toEqual([]); expect(w.runs).toEqual([]);
        const told = w.lines.filter((l) => l.includes('too easy to guess'));
        await look();
        expect(told).toHaveLength(1); expect(w.lines.filter((l) => l.includes('too easy to guess'))).toHaveLength(1);
        expect(told[0]).toMatch(/openssl rand -hex 32/); expect(w.lines.join()).not.toMatch(/eighteen-characters|aaaa/);
        vi.stubEnv('JWT_SECRET', 'hU3nW8eR1tY6iO9pB4vC7xM2qK5zJ0dF'); vi.stubEnv('SECRETS_ENCRYPTION_KEY', 'kV7rQ2mZ9xT4bN8wL1cH6yD3fG5jP0sA');
        await look();
        expect((await state()).weakKeys).toEqual([]); expect((await ask('/setup/code', { code: 'SETUP-0A1B2C3D4E5F6071' })).status).toBe(200);
    });
    it('holds one whose file was pasted by hand too, before its first start', async () => {
        w.read = { ...EMPTY, found: 'v16' };
        await look();
        expect(await state()).toMatchObject({ state: 'finishing', weakKeys: ['JWT_SECRET', 'SECRETS_ENCRYPTION_KEY'] }); expect(isOpen()).toBe(false); expect(w.boots).toEqual([]);
    });
    it('never holds an organisation that is already there, nor a database that cannot be read', async () => {
        w.read = { ...EMPTY, found: 'upgrade' }; await look();
        expect(await state()).toMatchObject({ state: 'upgrade', weakKeys: [] }); expect((await signIn(1)).status).toBe(200);
        w.read = { ...EMPTY, found: 'unreadable' }; await look();
        expect(await state()).toMatchObject({ state: 'unreadable', weakKeys: [] });
        w.read = { ...EMPTY, found: 'v16', firstStart: { at: 'x' } as unknown as Reading['firstStart'], licence: { at: 'x', textSha256: 'y' } }; await look();
        expect(isOpen()).toBe(true);
    });
});

describe('a new install', () => {
    beforeEach(async () => { w.door = true; await look(); });
    it('takes each step only after the one before it, and hands its code on to the first admin', async () => {
        for (const p of ['/setup/agree', '/setup/check', '/setup/run']) expect((await ask(p, {})).status, p).toBe(401);
        expect((await ask('/setup/code', { code: 'SETUP-FFFFFFFFFFFFFFFF' })).status).toBe(403);
        expect((await ask('/setup/code', { code: ' setup-0a1b2c3d4e5f6071 ' })).status).toBe(200);
        expect((await ask('/setup/check', {})).json.message).toMatch(/licence/);
        expect((await ask('/setup/run', {})).json.message).toMatch(/licence/);
        expect((await ask('/setup/agree', { text: licenceText().sha256 })).status).toBe(400);
        expect((await ask('/setup/agree', { agree: true, text: 'other' })).status).toBe(409);
        expect((await agree()).status).toBe(200);
        expect((await ask('/setup/run', {})).json.message).toMatch(/Check/);
        expect(w.agreements).toEqual([]);
        await ask('/setup/check', {}); await until(async () => (await state()).checked === true);
        await ask('/setup/run', {}); await until(() => isOpen());
        expect(w.runs).toEqual(['install check', 'install']);
        expect(w.agreements).toEqual([{ at: expect.any(String), textSha256: licenceText().sha256, by: 'console', userId: null, name: null }]);
        expect(w.boots).toEqual(['SETUP-0A1B2C3D4E5F6071']);
    });
    it('a refusal is shown to who is signed in, not to a visitor, and the run stays shut', async () => {
        await ask('/setup/code', { code: 'SETUP-0A1B2C3D4E5F6071' }); await agree();
        w.answer = { ok: false, why: 'refused', words: 'There is a table in the way. Nothing was changed.' };
        await ask('/setup/check', {}); await until(async () => (await state()).job === null);
        expect(await state()).toMatchObject({ checked: false, refusal: { act: 'check', words: 'There is a table in the way. Nothing was changed.' } });
        expect((await ask('/setup/run', {})).status).toBe(409);
        cookies.clear(); expect(JSON.stringify(await state())).not.toMatch(/table|refusal|checked/);
    });
    it('takes nothing from another site, from a form, or without its own mark, and only so many tries', async () => {
        const code = { code: 'SETUP-0A1B2C3D4E5F6071' };
        for (const [h, status] of [[{ origin: 'https://evil.example' }, 403], [{ origin: null }, 403], [{ origin: 'null' }, 403], [{ 'sec-fetch-site': 'cross-site' }, 403], [{ 'sec-fetch-site': 'same-site' }, 403], [{ 'x-myrsi-setup': null }, 403], [{ 'content-type': 'text/plain' }, 415]] as Array<[Record<string, string | null>, number]>)
            expect((await ask('/setup/code', code, h)).status, JSON.stringify(h)).toBe(status);
        expect(cookies.size).toBe(0);
        for (let i = 0; i < 9; i += 1) expect((await ask('/setup/code', { code: 'no' })).status).toBe(403);
        expect((await ask('/setup/code', code)).status).toBe(429);
    });
    it('no stranger can use up the owner\'s tries: not from one address, not from another site, not through a proxy nobody named', async () => {
        const code = { code: 'SETUP-0A1B2C3D4E5F6071' };
        for (const [name, env, stranger, owner] of [
            ['a named proxy', '1', { 'x-forwarded-for': '203.0.113.9' }, { 'x-forwarded-for': '198.51.100.4' }],
            ['an unnamed one', '0', { 'x-forwarded-for': '203.0.113.9' }, { 'x-forwarded-for': '198.51.100.4' }],
        ] as Array<[string, string, Record<string, string>, Record<string, string>]>) {
            vi.stubEnv('TRUST_PROXY_HOPS', env); gate.set('trust proxy', Number(env)); _resetAllowance(); cookies.clear();
            const got: number[] = [];
            for (let i = 0; i < 200; i += 1) got.push((await ask(['/setup/code', '/setup/look', '/setup/signed-in'][i % 3], { code: 'no', state: 'x' }, { ...stranger, cookie: null })).status);
            expect(got.at(-1), name).toBe(429);
            expect((await ask('/setup/look', {}, owner)).status, name).toBe(200);
            expect((await ask('/setup/code', code, owner)).status, name).toBe(200);
        }
        _resetAllowance(); cookies.clear();
        for (let i = 0; i < 200; i += 1) expect((await ask('/setup/code', { code: 'no' }, { origin: 'https://evil.example' })).status).toBe(403);
        expect((await ask('/setup/code', code)).status).toBe(200);
    });
    it('the right code is taken even when others have used up everybody\'s tries; a wrong one then is not', async () => {
        vi.stubEnv('TRUST_PROXY_HOPS', '1'); gate.set('trust proxy', 1);
        // One minute that does not end, and 400 strangers who each stay under their own limit.
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            const got = new Set<number>();
            for (let i = 0; i < 40; i += 1) for (const a of await Promise.all(Array.from({ length: 80 }, (_, n) => ask('/setup/code', { code: 'SETUP-FFFFFFFFFFFFFFFF' }, { 'x-forwarded-for': `2001:db8:${((i % 5) * 80 + n).toString(16)}::1`, cookie: null })))) got.add(a.status);
            expect([...got].sort()).toEqual([403, 429]);
            expect((await ask('/setup/code', { code: 'SETUP-FFFFFFFFFFFFFFFF' }, { 'x-forwarded-for': '198.51.100.4' })).status).toBe(429);
            expect((await ask('/setup/code', { code: 'SETUP-0A1B2C3D4E5F6071' }, { 'x-forwarded-for': '198.51.100.5' })).status).toBe(200);
        } finally { vi.useRealTimers(); }
    });
    it('whoever has signed in is not held up by what is asked from the same address', async () => {
        await ask('/setup/code', { code: 'SETUP-0A1B2C3D4E5F6071' });
        for (let i = 0; i < 100; i += 1) await ask('/setup/look', {}, { cookie: null });
        expect((await ask('/setup/look', {}, { cookie: null })).status).toBe(429);
        for (let i = 0; i < 30; i += 1) expect((await ask('/setup/look', {})).status).toBe(200);
        expect((await agree()).status).toBe(200);
    });
    it('a cookie somebody changed, or one signed with another secret, is nobody', async () => {
        await ask('/setup/code', { code: 'SETUP-0A1B2C3D4E5F6071' });
        const [text, mark] = String(cookies.get('myrsi_setup')).split('.');
        const more = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(text, 'base64url').toString()), agreedAt: 'x', textSha256: licenceText().sha256 })).toString('base64url');
        cookies.set('myrsi_setup', `${more}.${mark}`); expect((await ask('/setup/check', {})).status).toBe(401);
        cookies.set('myrsi_setup', `${text}.${mark}`); expect((await agree()).status).toBe(200);
        vi.stubEnv('JWT_SECRET', 'another-secret-of-some-length-0001'); expect((await agree()).status).toBe(401);
    });
});

describe('an upgrade', () => {
    beforeEach(async () => { w.read = { ...EMPTY, found: 'upgrade' }; w.door = true; await look(); });
    it('is for an active admin: anybody else is told to ask one', async () => {
        const no = await signIn(2);
        expect(no.status).toBe(403); expect(no.json.message).toMatch(/Ask your org's admin/); expect(cookies.has('myrsi_setup')).toBe(false);
        const yes = await signIn(1);
        expect(yes.json).toMatchObject({ me: { by: 'discord', name: 'Ada' }, agreed: false, backup: false, checked: false });
    });
    it('needs the backup too, runs once for two presses, and writes who agreed', async () => {
        await signIn(1); await agree();
        expect((await ask('/setup/check', {})).json.message).toMatch(/backup/);
        await ask('/setup/backup', { backup: true });
        await ask('/setup/check', {}); await until(async () => (await state()).checked === true);
        let free = () => undefined as void; w.hold = new Promise((r) => { free = r; });
        const two = await Promise.all([ask('/setup/run', {}), ask('/setup/run', {})]);
        expect(two.map((r) => r.status).sort()).toEqual([200, 409]);
        free(); await until(() => isOpen());
        expect(w.runs).toEqual(['upgrade check', 'upgrade']); expect(w.agreements[0]).toMatchObject({ by: 'discord', userId: 1, name: 'Ada' });
    });
    it('an admin who lost the role in between is stopped', async () => {
        await signIn(1); await agree(); w.admins.clear();
        expect((await ask('/setup/backup', { backup: true })).status).toBe(403); expect((await ask('/setup/run', {})).status).toBe(403);
    });
    it('without Discord keys there is the code from the console, good once', async () => {
        w.keys = false; await look();
        expect((await state()).discord).toBe(false); expect((await ask('/setup/sign-in', {})).status).toBe(409);
        const before = w.printed.length;
        expect((await ask('/setup/code', { code: 'SETUP-0A1B2C3D4E5F6071' })).status).toBe(200); expect(w.printed.length).toBe(before + 1);
    });
    it('a sign-in that another browser began is refused', async () => {
        const go = await ask('/setup/sign-in', {}); cookies.clear();
        expect((await ask('/setup/signed-in', { code: '1', state: new URL(go.json.go).searchParams.get('state') })).status).toBe(400);
    });
});

it('a file pasted by hand: the work is done, and the site waits for the licence, even while a note is still to be written', async () => {
    w.read = { ...EMPTY, found: 'v16', cameFrom: '15.8.0-open' };
    w.first = [{ open: true, later: true }];
    await look();
    expect(await state()).toMatchObject({ state: 'finishing', needsAgreement: true }); expect(isOpen()).toBe(false);
    await signIn(1); expect((await agree()).status).toBe(200);
    await until(() => isOpen()); expect(w.agreements).toHaveLength(1);
});
