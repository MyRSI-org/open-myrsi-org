import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { botInviteHref } from '../lib/discord';
import { MAX_ORG_STORAGE_BYTES, MAX_ORG_UPLOAD_BYTES } from '../lib/storage';
import { sizeWords } from '../lib/uploadLimits';
import { SHUT_LINES } from '../lib/openToVisitors';

// The guides are followed by people who cannot look a mistake up in the code: a setting that nothing reads, a message that is
// never said or a page that is not there costs them an evening. So each is held against the code.
const root = process.cwd();
const read = (f: string): string => readFileSync(path.join(root, f), 'utf8').replaceAll('\r\n', '\n');
const [EXTRAS, PARTNERS, UPKEEP] = ['docs/extras.md', 'docs/partner-orgs.md', 'docs/looking-after-it.md'];
const GUIDES = ['README.md', 'DEPLOYMENT_GUIDE.md', 'UPGRADE_TO_V16.md', 'CHANGELOG.md', 'SECURITY.md', EXTRAS, PARTNERS, UPKEEP];

const filesUnder = (dir: string): string[] => readdirSync(path.join(root, dir), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? filesUnder(`${dir}/${e.name}`) : /\.ts$/.test(e.name) ? [`${dir}/${e.name}`] : []));
const code = (f: string): string => read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const serverFiles = ['server.ts', ...filesUnder('api'), ...filesUnder('lib')];

/** Settings the server reads: by name, or from a file that takes them out of the environment by a list of names. */
const readByServer = new Set<string>();
for (const f of serverFiles) {
    const text = code(f);
    for (const m of text.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) readByServer.add(m[1]);
    for (const m of text.matchAll(/\b(?:serverKey|setting|getOrgSecret)\((?:[^()]*, )?'([A-Z][A-Z0-9_]+)'\)/g)) readByServer.add(m[1]);
    if (/process\.env\[/.test(text)) for (const m of text.matchAll(/'([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)'/g)) readByServer.add(m[1]);
}

/** Read, and left out of .env.example on purpose, each with why. */
const UNSAID: Record<string, string> = {
    SUPABASE_ANON_KEY: 'only to say in the log that nothing uses it',
    SECRETS_ENCRYPTION_KEY_OLD: 'the other name 15.x had for SECRETS_ENCRYPTION_KEY_PREVIOUS',
    DISCORD_INTERACTIONS_ORIGIN: 'for a developer whose own machine sits behind a tunnel',
    ORG_MEDIA_GC_DRY_RUN: 'for a developer looking at what the picture clean-up would take',
    ALLIANCE_DEV_ALLOW_LOOPBACK: 'for a developer with two servers on one machine',
};
/** 15.x settings the guides tell people to delete. */
const RETIRED = ['SUPABASE_ANON_KEY', 'SUPABASE_JWT_SECRET', 'MEDIA_SIGN_TTL_SECONDS', 'MEDIA_SIGN_TTL_EDITOR_SECONDS', 'SECURITY_EVENT_RETENTION_DAYS'];
/** Read by one command and never by the server. */
const FOR_A_COMMAND: Record<string, string> = { OLD_SUPABASE_URL: 'scripts/copyPictures.mjs', OLD_SUPABASE_SERVICE_ROLE_KEY: 'scripts/copyPictures.mjs' };

const example = [...read('.env.example').matchAll(/^#? ?([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]);
const namedIn = (guide: string): string[] => [...new Set([...read(guide).matchAll(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b(?!\.md)/g)].map((m) => m[0]))].filter((n) => n !== 'ON_ERROR_STOP');

describe('settings', () => {
    it('every setting in .env.example is read by the server, once', () => {
        expect(example.length).toBeGreaterThan(20);
        expect(new Set(example).size).toBe(example.length);
        expect(example.filter((n) => !readByServer.has(n))).toEqual([]);
    });
    it('every setting the server reads is in .env.example, or is left out for a reason', () => {
        expect([...readByServer].filter((n) => !example.includes(n) && !(n in UNSAID)).sort()).toEqual([]);
    });
    it.each(GUIDES)('%s names only settings that exist, and the retired ones as retired', (guide) => {
        const wrong = namedIn(guide).filter((n) => !example.includes(n) && !RETIRED.includes(n) && !(n in FOR_A_COMMAND && read(FOR_A_COMMAND[n]).includes(`'${n}'`)));
        expect(wrong).toEqual([]);
    });
    it('a retired setting is not in .env.example and is not used', () => {
        expect(RETIRED.filter((n) => example.includes(n))).toEqual([]);
        expect(RETIRED.filter((n) => readByServer.has(n) && !(n in UNSAID))).toEqual([]);
    });
});

describe('what the guides promise', () => {
    const deploy = read('DEPLOYMENT_GUIDE.md'), upkeep = read(UPKEEP);
    it('the retired settings are all named in both lists of them', () => {
        for (const g of ['UPGRADE_TO_V16.md', 'CHANGELOG.md']) {
            const line = read(g).split('\n').find((l) => l.includes('`MEDIA_SIGN_TTL_SECONDS`')) ?? '';
            expect([...line.matchAll(/`([A-Z_]+)`/g)].map((m) => m[1]).sort(), g).toEqual([...RETIRED].sort());
        }
    });
    it('the room for pictures is the room there is', () => {
        const [one, all] = [MAX_ORG_UPLOAD_BYTES, MAX_ORG_STORAGE_BYTES].map(sizeWords);
        expect(upkeep).toContain(`One picture may be ${one}, and all of them together ${all}.`);
        expect(deploy).toContain(`Over ${one}, or no room left`);
        expect(read('UPGRADE_TO_V16.md')).toContain(`${one} each and ${all} in all`);
        expect(read('.env.example')).toContain(`Empty: ${one} for one, ${all} for all together.`);
        const bucket = /'org-media','org-media',false,(\d+)/.exec(read('schema.sql'))?.[1];
        expect(upkeep).toContain(`cannot take more than ${sizeWords(Number(bucket))} in Supabase`);
    });
    it('the bot is invited with what the app itself asks for, and each permission is named', () => {
        const asked = new URL(botInviteHref('123456789012345678', '123456789012345679') as string).searchParams;
        const link = new URL(/https:\/\/discord\.com\/oauth2\/authorize\?\S+/.exec(deploy)?.[0] ?? '').searchParams;
        expect(link.get('permissions')).toBe(asked.get('permissions'));
        expect(link.get('scope')).toBe(asked.get('scope'));
        // Discord's own names, by the bit each stands for.
        const BITS: Record<string, number> = {
            'Manage Channels': 4, 'Manage Roles': 28, 'Manage Events': 33, 'View Channels': 10, 'Send Messages': 11, 'Embed Links': 14, 'Add Reactions': 6,
            'Read Message History': 16, 'Mention Everyone': 17, Connect: 20, 'Move Members': 24,
        };
        const named = (/Discord shows what it asks for: ([^.]+)\./.exec(deploy)?.[1] ?? '').split(/, | and /);
        expect(named.reduce((sum, n) => sum | (1n << BigInt(BITS[n] ?? 63)), 0n).toString()).toBe(asked.get('permissions'));
    });
    it('nobody needs a terminal for the two random values', () => {
        expect(deploy).toMatch(/password manager[^\n]+64 letters and digits/);
        expect(deploy).toContain('NewGuid()');
    });
    it('a backup in another project is said to have no pictures, wherever one is made or put back', () => {
        const upgrade = read('UPGRADE_TO_V16.md');
        expect(upgrade).toContain('**missing in the test copy**');
        expect(upgrade).toContain('(./docs/looking-after-it.md#copying-the-pictures)');
        expect(upkeep).toContain('npm run pictures:copy');
    });
    it('no backup goes into a new project without the lines that close it, the same in both guides and in the red line of Server health', () => {
        for (const g of ['UPGRADE_TO_V16.md', UPKEEP]) {
            const lines = read(g).replace(/^ +/gm, '');
            const at = lines.indexOf('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;');
            expect(at, g).toBeGreaterThan(0);
            expect(lines.indexOf('pg_restore --no-owner'), g).toBeGreaterThan(at);
            for (const what of ['TABLES', 'SEQUENCES', 'ROUTINES']) expect(lines, g).toContain(`ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON ${what} FROM anon, authenticated;`);
            expect(lines, g).toContain('ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON ROUTINES FROM PUBLIC;');
            expect(lines, g).toContain(SHUT_LINES.replaceAll('; ', ';\n'));
        }
        expect(read('components/open/ServerHealth.tsx')).toContain("'Open database'");
        expect(upkeep).toContain('**Open database**');
    });
    it('the way back with a backup keeps its order: stopped, closed, the old schema, everyone out, started', () => {
        const way = read('UPGRADE_TO_V16.md').split('### With your own backup instead')[1].split('\n### ')[0];
        const at = ['**Stop v16,**', 'closing lines first', 'Open `schema.sql` **of the 15.x version you had**', "'force_logout_timestamp'", 'setval(pg_get_serial_sequence', 'Start 15.x with'].map((w) => way.indexOf(w));
        expect(at.every((x) => x >= 0), String(at)).toBe(true);
        expect([...at].sort((a, b) => a - b)).toEqual(at);
    });
});

// ── The messages ──────────────────────────────────────────────────────
const SQL = ['v16-upgrade.sql', 'v16-undo.sql', 'schema.sql', 'setup.sql'];
/** Every sentence a database file can stop with, its holes as `%`. */
const stops = (f: string): string[] => [...read(f).matchAll(/RAISE EXCEPTION '((?:[^']|'')*)'/g)].map((m) => m[1].replaceAll("''", "'"));
const pageWords = filesUnder('lib/setup').map(read).join('\n');
/** The first column of the guide's tables of messages. */
const rows = [...read('UPGRADE_TO_V16.md').matchAll(/^\| (?!It says|---)([^|]+) \| [^|]+ \|$/gm)].map((m) => m[1].trim())
    .concat([...read('UPGRADE_TO_V16.md').matchAll(/^- (The (?:rows|table|MyRSI server|organisation row)[^\n]+|Something still leans[^\n]+|These functions[^\n]+)$/gm)].map((m) => m[1].trim()));
const holds = (message: string, row: string): boolean => {
    let at = 0;
    for (const piece of row.split('…').map((p) => p.trim()).filter(Boolean)) {
        const i = message.indexOf(piece, at);
        if (i < 0) return false;
        at = i + piece.length;
    }
    return true;
};

describe('the messages in the upgrade guide', () => {
    const all = SQL.flatMap(stops);
    it('every message in the tables is one the upgrade, the way back or the page can say', () => {
        expect(rows.length).toBeGreaterThan(30);
        expect(rows.filter((r) => !all.some((m) => holds(m, r)) && !holds(pageWords, r))).toEqual([]);
    });
    it.each(['v16-upgrade.sql', 'v16-undo.sql'])('every message %s can stop with is in the guide', (f) => {
        const said = stops(f);
        expect(said.length).toBeGreaterThan(5);
        expect(said.filter((m) => /Nothing was changed/.test(m) && !rows.some((r) => holds(m, r)))).toEqual([]);
    });
});

describe('what the guides point at', () => {
    it.each(GUIDES)('%s: every file and every heading it links to is there', (guide) => {
        const slug = (h: string): string => h.toLowerCase().replace(/[^\w\- ]/g, '').trim().replaceAll(' ', '-');
        const headings = (f: string): string[] => [...read(f).matchAll(/^#+ (.+)$/gm)].map((m) => slug(m[1]));
        const bad: string[] = [];
        for (const [, to] of read(guide).matchAll(/\]\((?!https?:|mailto:)([^)]+)\)/g)) {
            const [file, anchor] = to.split('#');
            const target = file === '' ? guide : path.posix.join(path.posix.dirname(guide), file);
            if (!existsSync(path.join(root, target)) || (anchor !== undefined && !headings(target).includes(anchor))) bad.push(to);
        }
        expect(bad).toEqual([]);
    });
    it('the buttons and pages it sends people to are called that', () => {
        const app = ['lib/setup', 'lib/adminConsole', 'components/open', 'components/views/admin', 'components/views/onboarding'].flatMap((d) => readdirSync(path.join(root, d), { recursive: true, encoding: 'utf8' })
            .filter((f) => /\.tsx?$/.test(f)).map((f) => read(`${d}/${f}`))).join('\n');
        const said = GUIDES.map(read).join('\n');
        for (const words of ['Check the database', 'Install MyRSI', 'Check my data', 'Upgrade to v16', 'Sign in with a code instead', 'Fetch the lists', 'Lists of the game',
            'Use the new key', 'Turn on', 'Check again', 'Health check', 'Data & maintenance', 'Permission sets', 'Audit log',
            'Close the site', 'Open the site', 'Sign everyone out', 'Set in the server\'s settings', 'Verify later']) {
            expect(said, words).toContain(words);
            expect(app.replaceAll('&amp;', '&'), words).toContain(words);
        }
    });
    it('the steps for linking with another org are what the pages say', () => {
        const pages = readdirSync(path.join(root, 'components/views/alliances'), { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f)).map((f) => read(`components/views/alliances/${f}`)).join('\n');
        for (const words of ['Pair with an org', 'Make a code', 'Their address', 'Their code', 'Add partner', 'Connect', 'New codes', 'What we share', 'We send up to', 'We take in up to', 'Sync now', 'End partnership', 'Pair again']) {
            expect(read(PARTNERS), words).toContain(words);
            expect(pages, words).toContain(words);
        }
    });
    it('the commands exist', () => {
        const scripts = Object.keys((JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts);
        const named = GUIDES.flatMap((g) => [...read(g).matchAll(/npm run ([a-z:]+)/g)].map((m) => m[1]));
        expect(named.filter((n) => !scripts.includes(n))).toEqual([]);
    });
    it('the section the server\'s own refusal sends people to is there', () => {
        expect(read('lib/sessionSecretPolicy.ts')).toContain('Rotating the session secret');
        expect(read('lib/sessionSecretPolicy.ts')).toContain(`${UPKEEP}: Rotating the session secret`);
        expect(read('lib/envGuard.ts')).toContain(`${UPKEEP}: Changing the encryption key`);
        expect(read(UPKEEP)).toMatch(/^## Rotating the session secret$/m);
        expect(read(UPKEEP)).toMatch(/^## Changing the encryption key$/m);
    });
    it('the Node version is the same everywhere', () => {
        const engines = (JSON.parse(read('package.json')) as { engines: { node: string } }).engines.node.replace('>=', '');
        for (const g of ['README.md', 'DEPLOYMENT_GUIDE.md', 'UPGRADE_TO_V16.md']) {
            const said = [...read(g).matchAll(/Node (\d+(?:\.\d+)*)/g)].map((m) => m[1]);
            expect(said.length, g).toBeGreaterThan(0);
            expect(said.filter((v) => v !== engines), g).toEqual([]);
        }
    });
    it('the ones for a new install and for an upgrade say near the top that a hosted export cannot be brought in yet', () => {
        for (const g of ['README.md', 'DEPLOYMENT_GUIDE.md', 'UPGRADE_TO_V16.md']) {
            const at = read(g).indexOf('exported from the hosted service is **not in this release**. It comes in the next one.');
            expect(at, g).toBeGreaterThan(0);
            expect(at, g).toBeLessThan(2_900);
        }
    });
    it('no em dash in any of them', () => {
        expect(GUIDES.filter((g) => read(g).includes('\u2014'))).toEqual([]);
    });
});
