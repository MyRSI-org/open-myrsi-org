/**
 * The bundle scan: `npm run build` runs it straight after `vite build`, so a Supabase key, host or API path in anything
 * the browser is served fails the build. Each case here runs the real command over a folder of planted files, as the build
 * does, and reads its exit code and everything it printed.
 *
 * Every key-shaped plant is made at run time (joined from parts): a literal one in this file would be a secret to GitHub.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { timeBudget } from './helpers/timeBudget';

const ROOT = process.cwd();
const SCRIPT = path.join(ROOT, 'scripts', 'scanBundleForKeys.mjs');

const made: string[] = [];
afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }); });

/** A folder holding these files (a path may name folders). */
function folder(files: Record<string, string | Buffer>): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'bundle-scan-'));
    made.push(dir);
    for (const [name, body] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        writeFileSync(path.join(dir, name), body);
    }
    return dir;
}

/** The command, with this environment's own Supabase values out of the way (tests/setup.ts stubs some). */
function scan(args: string[], env: Record<string, string> = {}, cwd = ROOT) {
    const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith('SUPABASE_')));
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, env: { ...base, ...env } as NodeJS.ProcessEnv, encoding: 'utf8', timeout: timeBudget(30_000) });
    const printed = `${r.stdout}${r.stderr}`;
    const findings = printed.split(/\r?\n/).map((l) => /^Bundle scan: (\S+): (.+)$/.exec(l))
        .filter((m): m is RegExpExecArray => m !== null).map((m) => `${m[1]}: ${m[2]}`);
    return { code: r.status, printed, findings: findings.sort() };
}

const b64 = (v: unknown) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
const jwt = (claims: unknown) => [b64({ alg: 'HS256', typ: 'JWT' }), b64(claims), 'c2lnbmF0dXJlLW9mLW5vdGhpbmc'].join('.');
const REF = 'qwertyuiopasdfghjklz';
const PUBLISHABLE = ['sb', 'publishable', 'Pk4xY7zQ2mN8vB3c'].join('_');
const SECRET = ['sb', 'secret', 'Sk9-wE_5rT1uI6oP'].join('_');

const LABEL = {
    publishable: 'a Supabase publishable key (sb_publishable_)',
    secret: 'a Supabase secret key (sb_secret_)',
    jwt: 'a Supabase JWT key',
    host: 'a Supabase host (supabase.co or supabase.in)',
    pooler: 'a Supabase pooler host (pooler.supabase.com)',
    path: (name: string) => `the Supabase API path /${name}/v1`,
};

describe('the bundle scan', () => {
    it('finds every pattern in every kind of file, names the file and the pattern, and prints no match', () => {
        const anon = jwt({ iss: 'issuer', ref: REF, role: 'anon' });
        const plants: Array<{ file: string; body: string | Buffer; label: string; never: string }> = [
            { file: 'assets/index-a.js', body: `const k="${PUBLISHABLE}";`, label: LABEL.publishable, never: PUBLISHABLE },
            { file: 'assets/index-b.css', body: `/* ${SECRET} */`, label: LABEL.secret, never: SECRET },
            // The shortest body that counts: ten characters.
            { file: 'assets/ten.js', body: ['x="sb', 'secret', '0123456789"'].join('_'), label: LABEL.secret, never: '0123456789' },
            { file: 'assets/tenpub.js', body: ['x="sb', 'publishable', '9876543210"'].join('_'), label: LABEL.publishable, never: '9876543210' },
            { file: 'assets/anon.js', body: `a("${anon}")`, label: LABEL.jwt, never: anon },
            { file: 'assets/authed.js', body: `a('${jwt({ role: 'authenticated' })}')`, label: LABEL.jwt, never: jwt({ role: 'authenticated' }) },
            { file: 'assets/service.js', body: `a(\`${jwt({ role: 'service_role', iat: 1 })}\`)`, label: LABEL.jwt, never: jwt({ role: 'service_role', iat: 1 }) },
            { file: 'assets/iss.js', body: `a("${jwt({ iss: 'supabase', exp: 1 })}")`, label: LABEL.jwt, never: jwt({ iss: 'supabase', exp: 1 }) },
            { file: 'assets/issurl.js', body: `a("${jwt({ iss: `https://${REF}.Supabase.red/auth`, role: 'x' })}")`, label: LABEL.jwt, never: REF },
            // The shortest claims that count, a key met in the middle of a dotted run, and a header of another spelling.
            { file: 'assets/shortest.js', body: `a("${jwt({ role: 'anon' })}")`, label: LABEL.jwt, never: jwt({ role: 'anon' }) },
            { file: 'assets/dotted.js', body: `x.y.${anon}.z`, label: LABEL.jwt, never: anon },
            { file: 'assets/oddheader.js', body: `"${[b64(' { "alg" : "none" }'), b64({ role: 'anon', n: 1 }), 'sig'].join('.')}"`, label: LABEL.jwt, never: b64({ role: 'anon', n: 1 }) },
            { file: 'index.html', body: `<link href="https://${REF}.supabase.co">`, label: LABEL.host, never: REF },
            { file: 'assets/in.js', body: `"wss://${REF}.SUPABASE.IN/x"`, label: LABEL.host, never: REF },
            { file: 'assets/hostend.js', body: `${REF}.supabase.co`, label: LABEL.host, never: REF },
            { file: 'assets/hostport.js', body: `"${REF}.supabase.co:443"`, label: LABEL.host, never: REF },
            { file: 'assets/hostregex.js', body: `/^https:\\/\\/${REF}\\.supabase\\.co$/`, label: LABEL.host, never: REF },
            { file: 'assets/hostpercent.js', body: `"u=https%3A%2F%2F${REF}.supabase%2Eco%2Fx"`, label: LABEL.host, never: REF },
            { file: 'assets/hosthex.js', body: `"${REF}.supabase\\x2eco"`, label: LABEL.host, never: REF },
            { file: 'assets/hostunicode.js', body: `"${REF}.supabase\\u002ein"`, label: LABEL.host, never: REF },
            { file: 'assets/rest.js', body: 'fetch(b+"/rest/v1/users")', label: LABEL.path('rest'), never: 'v1/users' },
            // As supabase-js writes them: no leading slash.
            { file: 'assets/sdk.js', body: 'new URL("realtime/v1",b)', label: LABEL.path('realtime'), never: 'new URL' },
            { file: 'assets/auth.js', body: 'u=`${b}/auth/v1`', label: LABEL.path('auth'), never: 'u=`' },
            { file: 'assets/storage.js', body: 'r=/\\/storage\\/v1\\/object/', label: LABEL.path('storage'), never: 'object' },
            { file: 'assets/functions.js', body: '"x=%2Ffunctions%2Fv1%2Fgo"', label: LABEL.path('functions'), never: '2Fgo' },
            { file: 'assets/escaped.js', body: '"\\u002frest\\x2fv1"', label: LABEL.path('rest'), never: 'x2fv1' },
            // A map carries its sources as one JSON string, whatever the bundle beside it became.
            { file: 'assets/index-a.js.map', body: JSON.stringify({ version: 3, sourcesContent: [`const k = "${PUBLISHABLE}";\n`] }), label: LABEL.publishable, never: PUBLISHABLE },
            { file: 'assets/path.js.map', body: JSON.stringify({ sourcesContent: ['const r = /\\/auth\\/v1/;'] }), label: LABEL.path('auth'), never: 'const r' },
            { file: 'site.webmanifest', body: JSON.stringify({ start_url: `https://${REF}.supabase.co` }), label: LABEL.host, never: REF },
            { file: 'icon.svg', body: `<svg><!-- ${SECRET} --></svg>`, label: LABEL.secret, never: SECRET },
            { file: 'noextension', body: SECRET, label: LABEL.secret, never: SECRET },
            { file: '.hidden/deep/er/x.txt', body: PUBLISHABLE, label: LABEL.publishable, never: PUBLISHABLE },
            { file: 'media/p.png', body: Buffer.concat([Buffer.from([0x89, 0x50, 0, 255, 254]), Buffer.from(SECRET), Buffer.from([0, 200])]), label: LABEL.secret, never: SECRET },
        ];
        const dir = folder({ ...Object.fromEntries(plants.map((p) => [p.file, p.body])), 'assets/clean.js': 'export const a = 1;' });
        const r = scan([dir]);
        expect(r.code).toBe(1);
        expect(r.findings).toEqual(plants.map((p) => `${p.file}: ${p.label}`).sort());
        for (const p of plants) expect(r.printed, p.file).not.toContain(p.never);
        // Not in part either: no run of a planted key reaches the log.
        for (const part of [PUBLISHABLE.slice(15), SECRET.slice(10), anon.slice(0, 12)]) expect(r.printed).not.toContain(part);
        expect(r.printed).toContain(`FAILED: ${plants.length} finding(s) in ${plants.length + 1} file(s)`);
    }, timeBudget(30_000));

    it('names every pattern a file holds, and fails on one finding among clean files', () => {
        const dir = folder({
            'a.js': `"https://${REF}.supabase.co/rest/v1?apikey=${PUBLISHABLE}"`,
            'b.js': 'export const b = 2;',
        });
        const r = scan([dir]);
        expect(r.code).toBe(1);
        expect(r.findings).toEqual([`a.js: ${LABEL.host}`, `a.js: ${LABEL.path('rest')}`, `a.js: ${LABEL.publishable}`].sort());
    }, timeBudget(30_000));

    it('passes the near misses', () => {
        const dir = folder({
            // The legal pages name Supabase and may link to its site.
            'assets/legal.js': '"Supabase (Database & Authentication)","https://supabase.com/privacy","supabase.company","supabase.info","a supabase.indeed","supabase.co-op"',
            'assets/short.js': `${['"sb', 'publishable', '123456789"'].join('_')},${['"sb', 'secret', '123456789"'].join('_')},"sb_publishable_","sb_secret_","sb_other_0123456789abcdef"`,
            'assets/jwt.js': `"${jwt({ role: 'member', iss: 'myrsi' })}","${jwt({ iss: 'https://livekit.example', sub: 'anon' })}","${jwt(['anon', 'service_role'])}","${jwt('"anon authenticated"')}","${jwt(`null${' '.repeat(20)}`)}"`,
            // Claims with nothing after them, or nothing before: no signature and no header, so no key.
            'assets/parts.js': `"${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ role: 'anon' })}","${b64({ role: 'anon' })}","aaaaaaaa.bbbbbbbb.${b64({ role: 'anon' })}","${b64({ role: 'anon' })}.aaaaaaaa.bbbbbbbb",exportsxxxxxxxxxx.prototypexxxxxxxxxxxxx.propertyxxxxxxxx`,
            'assets/paths.js': '"/latest/v1","/rest/v10","/rest/v1beta","/oauth/v1/x","/v1/rest","/rest/v2","rest-v1","my_storage/v1","forest/v1","/auth/v11","/realtime/v1_2"',
            'assets/words.js': '{"role":"anon","service_role":1,"apikey":"x","rest":"v1"}',
            'index.html': '<!doctype html><title>MyRSI</title>',
        });
        const r = scan([dir]);
        expect(r.findings).toEqual([]);
        expect(r.printed).toMatch(/^Bundle scan: 7 files, no Supabase key, host or API path/);
        expect(r.code).toBe(0);
    }, timeBudget(30_000));

    // The pooler's host, the GraphQL path, a key written with escaped dots, and a quoted environment value.
    it('finds the four shapes it once missed, names each, and prints no match', () => {
        const anon = jwt({ iss: 'issuer', ref: REF, role: 'anon' });
        const plants: Array<{ file: string; body: string; label: string; never: string }> = [
            { file: 'assets/pooler.js', body: `"postgresql://postgres.${REF}:pw@aws-0-eu-west-2.pooler.supabase.com:6543/postgres"`, label: LABEL.pooler, never: REF },
            { file: 'assets/poolerescaped.js', body: `/aws-0-eu-west-2\\.pooler\\.supabase\\.com/`, label: LABEL.pooler, never: 'eu-west-2' },
            { file: 'assets/graphql.js', body: 'fetch(b+"/graphql/v1")', label: LABEL.path('graphql'), never: 'fetch' },
            { file: 'assets/jwtregex.js', body: `const r = /${anon.split('.').join('\\.')}/;`, label: LABEL.jwt, never: anon.split('.')[1] },
            { file: 'assets/jwtjson.js.map', body: JSON.stringify({ sourcesContent: [anon.split('.').join('\\.')] }), label: LABEL.jwt, never: anon.split('.')[1] },
            { file: 'assets/jwthex.js', body: `"${anon.split('.').join('\\x2e')}"`, label: LABEL.jwt, never: anon.split('.')[1] },
        ];
        const r = scan([folder(Object.fromEntries(plants.map((p) => [p.file, p.body])))]);
        expect(r.code).toBe(1);
        expect(r.findings).toEqual(plants.map((p) => `${p.file}: ${p.label}`).sort());
        for (const p of plants) expect(r.printed, p.file).not.toContain(p.never);

        // An environment value written with its quotes on is compared without them, and never printed.
        const quoted = 'probe-quoted-value-777888';
        for (const value of [`"${quoted}"`, `'${quoted}'`, ` "${quoted}" `]) {
            const q = scan([folder({ 'a.js': `k="${quoted}"` }), '--compare-env'], { SUPABASE_ANON_KEY: value });
            expect([q.code, q.findings], value).toEqual([1, ['a.js: the value of SUPABASE_ANON_KEY']]);
            expect(q.printed).not.toContain(quoted);
        }
        const url = scan([folder({ 'a.js': '"https://db.quoted-probe.example/x"' }), '--compare-env'], { SUPABASE_URL: '"https://db.quoted-probe.example"' });
        expect(url.findings).toEqual(['a.js: the host of SUPABASE_URL']);
    }, timeBudget(60_000));

    it('still passes supabase.com in legal text, /graphql/v10, and a quoted placeholder too short to be a key', () => {
        const r = scan([folder({
            'assets/legal.js': '"https://supabase.com/privacy","supabase.com","pooler.supabase.company","my-pooler.example.com"',
            'assets/paths.js': '"/graphql/v10","/graphql/v1beta","/graphql","mygraphql/v1"',
            'assets/dots.js': `"a\\.b\\.c","x2e.y2e.z2e","${b64({ role: 'anon' })}\\.only"`,
            'assets/env.js': '"test-value"',
        }), '--compare-env'], { SUPABASE_ANON_KEY: '"test-value"', SUPABASE_AUTH_KEY: "'short'" });
        expect(r.findings).toEqual([]);
        expect(r.code).toBe(0);
        expect(r.printed).toContain('the environment holds no Supabase value to compare');
    }, timeBudget(30_000));

    it('reads a long run of one alphabet once, not once per character', () => {
        const dir = folder({ 'assets/run.js': `"${'a'.repeat(3_000_000)}"`, 'assets/chain.js': `${'abcdefgh.'.repeat(300_000)}x` });
        const started = Date.now();
        expect(scan([dir]).code).toBe(0);
        expect(Date.now() - started).toBeLessThan(timeBudget(10_000));
    }, timeBudget(40_000));

    // keyless-c verify LOW 2: a run of backslashes is tried from its start only. Before, every backslash of a run started the
    // slash and dot forms again (20 KB took 2.3 s; 3 MB, minutes).
    it('reads a long run of backslashes once, not once per backslash, and still finds a slash or a dot behind one', () => {
        const run = '\\'.repeat(3_000_000);
        const dir = folder({
            'assets/slashes.js': `"${run}"`,
            'assets/between.js': `rest${run.slice(0, 1_000_000)}v1 supabase${run.slice(0, 1_000_000)}co ${run.slice(0, 1_000_000)}x2f`,
        });
        const started = Date.now();
        const r = scan([dir]);
        expect(r.findings).toEqual([]);
        expect(r.code).toBe(0);
        expect(Date.now() - started).toBeLessThan(timeBudget(5_000));
        const behind = scan([folder({ 'a.js': `"rest${'\\'.repeat(5000)}/v1"`, 'b.js': `x.${'\\'.repeat(5000)}x2frest\\u002fv1` })]);
        expect(behind.findings).toEqual([`a.js: ${LABEL.path('rest')}`, `b.js: ${LABEL.path('rest')}`]);
        expect(behind.code).toBe(1);
    }, timeBudget(40_000));

    // A file the scan is not allowed to read fails the build, named, never passed over.
    it.skipIf(process.platform !== 'win32' && process.getuid?.() === 0)('fails on a file it cannot read, by its name', () => {
        const dir = folder({ 'assets/a.js': 'x', 'assets/locked.js': 'x' });
        const locked = path.join(dir, 'assets', 'locked.js');
        const windows = process.platform === 'win32';
        // Everyone refused reading it; put back before the folder is removed.
        if (windows) expect(spawnSync('icacls', [locked, '/deny', '*S-1-1-0:(R)']).status).toBe(0);
        else chmodSync(locked, 0o000);
        try {
            const r = scan([dir]);
            expect(r.findings).toEqual(['assets/locked.js: could not be read']);
            expect(r.code).toBe(1);
        } finally {
            if (windows) spawnSync('icacls', [locked, '/remove:d', '*S-1-1-0']);
            else chmodSync(locked, 0o644);
        }
    }, timeBudget(30_000));

    describe("the build's own environment", () => {
        const HOST = 'db.keyless-probe.example';
        const ENV = {
            SUPABASE_URL: `https://${HOST}`,
            SUPABASE_ANON_KEY: 'probe-anon-value-000111',
            SUPABASE_SERVICE_ROLE_KEY: 'probe-service-value-222333',
            SUPABASE_AUTH_KEY: 'probe-auth-value-444555',
        };
        const files = {
            'assets/host.js': `"https://${HOST.toUpperCase()}/anything"`,
            'assets/anon.js': `k="${ENV.SUPABASE_ANON_KEY}"`,
            'assets/service.js.map': JSON.stringify({ sourcesContent: [ENV.SUPABASE_SERVICE_ROLE_KEY] }),
            'assets/auth.js': `k="${ENV.SUPABASE_AUTH_KEY}"`,
            'assets/clean.js': 'x',
        };

        it('finds its exact host and its exact key values under --compare-env, and prints none', () => {
            const r = scan([folder(files), '--compare-env'], ENV);
            expect(r.code).toBe(1);
            expect(r.findings).toEqual([
                'assets/host.js: the host of SUPABASE_URL',
                'assets/anon.js: the value of SUPABASE_ANON_KEY',
                'assets/service.js.map: the value of SUPABASE_SERVICE_ROLE_KEY',
                'assets/auth.js: the value of SUPABASE_AUTH_KEY',
            ].sort());
            for (const value of [HOST, ENV.SUPABASE_ANON_KEY, ENV.SUPABASE_SERVICE_ROLE_KEY, ENV.SUPABASE_AUTH_KEY]) {
                expect(r.printed.toLowerCase()).not.toContain(value.toLowerCase());
            }
        }, timeBudget(30_000));

        it('compares each on its own, and a clean pass says what was compared, never a value', () => {
            for (const name of Object.keys(ENV) as Array<keyof typeof ENV>) {
                const r = scan([folder(files), '--compare-env'], { [name]: ENV[name] });
                expect(r.findings, name).toHaveLength(1);
                expect(r.code, name).toBe(1);
            }
            const clean = scan([folder({ 'a.js': 'x' }), '--compare-env'], ENV);
            expect(clean.code).toBe(0);
            expect(clean.printed).toContain('also compared with SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_AUTH_KEY');
            for (const value of [HOST, ...Object.values(ENV)]) expect(clean.printed).not.toContain(value);
            const none = scan([folder(files), '--compare-env']);
            expect(none.code).toBe(0);
            expect(none.printed).toContain('the environment holds no Supabase value to compare');
        }, timeBudget(60_000));

        it('trims a value, compares an address that is no URL as written, and takes the port as part of the host', () => {
            const C = '--compare-env';
            expect(scan([folder({ 'a.js': `"${ENV.SUPABASE_AUTH_KEY}"` }), C], { SUPABASE_AUTH_KEY: ` ${ENV.SUPABASE_AUTH_KEY} ` }).code).toBe(1);
            expect(scan([folder({ 'a.js': `"${HOST}"` }), C], { SUPABASE_URL: HOST.toUpperCase() }).code).toBe(1);
            expect(scan([folder({ 'a.js': '"http://gateway:8000/x"' }), C], { SUPABASE_URL: 'http://gateway:8000' }).code).toBe(1);
            expect(scan([folder({ 'a.js': '"http://127.0.0.1:54321/x"' }), C], { SUPABASE_URL: 'http://127.0.0.1:54321' }).code).toBe(1);
            expect(scan([folder({ 'a.js': '"http://127.0.0.1:3000/x"' }), C], { SUPABASE_URL: 'http://127.0.0.1:54321' }).code).toBe(0);
        }, timeBudget(30_000));

        // The build gets no secret, so the scan needs none. Before, it read SUPABASE_URL and the three keys from whatever
        // environment it ran in; now it reads them only when asked.
        it('reads no value from its environment without --compare-env, whatever the environment holds, and says so', () => {
            const r = scan([folder(files)], ENV);
            expect(r.findings).toEqual([]);
            expect(r.code).toBe(0);
            expect(r.printed).toContain('values not compared: --compare-env compares them where they are set');
            for (const value of [HOST, ...Object.values(ENV)]) expect(r.printed).not.toContain(value);
            // The patterns still need no value: a key by its shape fails the build with an empty environment.
            const shaped = scan([folder({ 'a.js': `k="${SECRET}"`, 'b.js': `"https://${REF}.supabase.co"` })]);
            expect(shaped.findings).toEqual(['a.js: ' + LABEL.secret, 'b.js: ' + LABEL.host]);
            expect(shaped.code).toBe(1);
        }, timeBudget(30_000));

        it('refuses a flag it does not know and a second folder, with its usage', () => {
            for (const args of [[folder({ 'a.js': 'x' }), '--compare'], [folder({ 'a.js': 'x' }), folder({ 'b.js': 'x' })]]) {
                const r = scan(args, ENV);
                expect(r.code).toBe(2);
                expect(r.printed).toContain('usage: node scripts/scanBundleForKeys.mjs [directory] [--compare-env]');
            }
        }, timeBudget(30_000));

        it('does not compare a placeholder too short to be a key, or a host that is a bare word', () => {
            const r = scan([folder({ 'a.js': '"localhost","test","anon"' }), '--compare-env'], { SUPABASE_URL: 'http://localhost', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'test', SUPABASE_AUTH_KEY: '' });
            expect(r.code).toBe(0);
            expect(r.printed).toContain('the environment holds no Supabase value to compare');
        }, timeBudget(30_000));
    });

    it('fails on a folder with nothing to read, a folder that is not there, and an entry it will not follow', () => {
        const empty = scan([folder({})]);
        expect(empty.code).toBe(1);
        expect(empty.printed).toMatch(/holds no file/);
        const missing = scan([path.join(folder({}), 'nowhere')]);
        expect(missing.code).toBe(1);
        expect(missing.printed).toMatch(/could not be listed \(ENOENT\)/);

        const elsewhere = folder({ 'k.js': SECRET });
        const dir = folder({ 'a.js': 'x' });
        symlinkSync(elsewhere, path.join(dir, 'linked'), 'junction');
        const linked = scan([dir]);
        expect(linked.code).toBe(1);
        expect(linked.findings).toEqual(['linked: not a plain file, so not read']);
    }, timeBudget(30_000));

    it('reads dist under the folder it runs in when no folder is named', () => {
        const cwd = folder({ 'dist/assets/a.js': SECRET, 'elsewhere/b.js': PUBLISHABLE });
        const r = scan([], {}, cwd);
        expect(r.code).toBe(1);
        expect(r.findings).toEqual([`assets/a.js: ${LABEL.secret}`]);
    }, timeBudget(30_000));

    it('is the build step straight after vite build, and the server is compiled after it', () => {
        const { scripts } = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
        expect(scripts.build.split('&&').map((s) => s.trim())).toEqual(['vite build', 'node scripts/scanBundleForKeys.mjs', 'npm run build:server']);
        expect(scripts['build:server']).toBe('node scripts/buildServer.mjs');
        expect(scripts.typecheck).toContain('tsc.js --noEmit');
    });
});
