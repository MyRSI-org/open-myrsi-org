// The bundle scan: `npm run build` runs it straight after `vite build`, and the build fails if anything the browser is
// served holds a Supabase key, a Supabase host or a Supabase API path.
//
//   node scripts/scanBundleForKeys.mjs [directory] [--compare-env]      the directory defaults to dist under the current folder
//
// The patterns need no secret: they find a key, a host or a path by its shape. The exact values of SUPABASE_URL's host and
// the Supabase keys are compared ONLY with --compare-env, run by hand where those values are set. Without the flag the
// scan reads none of them from its environment, whatever the environment holds.
//
// Every file under the directory is read, whatever its extension, one at a time and dropped before the next (the 4 GB
// build box: the peak is the largest single file). A finding is named by its file and its pattern, NEVER by the match, so
// the deploy log holds no key. Exit 0 only when every file was read and none matched; a folder with nothing in it, a file
// that cannot be read and an entry that is neither a file nor a folder all fail ("could not tell" is not a pass).
//
// A slash or a dot is matched however a bundle or a map may write it: plain, behind backslashes (a regex literal, a JSON
// string), as an \x or \u escape, or percent-encoded. A run of backslashes is tried from its start only (the lookbehind): from
// there the run is taken whole, so what is found is the same, and a long run costs its length once, not its length squared.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const SLASH = String.raw`(?:(?<!\\)\\*/|%2f|(?<!\\)\\+x2f|(?<!\\)\\+u002f)`;
const DOT = String.raw`(?:(?<!\\)\\*\.|%2e|(?<!\\)\\+x2e|(?<!\\)\\+u002e)`;

const PUBLISHABLE_KEY = /sb_publishable_[A-Za-z0-9_-]{10}/;
const SECRET_KEY = /sb_secret_[A-Za-z0-9_-]{10}/;
/**
 * The end is anchored at the host's own end, so supabase.com in the legal pages passes, as does a longer word (.company).
 * The front is open on purpose: the project's ref stands there, and a lookalike host is not worth missing the real one.
 */
const SUPABASE_HOST = new RegExp(String.raw`supabase${DOT}(?:co|in)(?![A-Za-z0-9-])`, 'i');
/** The database pooler's host (aws-0-<region>.pooler.supabase.com): supabase.com alone, as the legal pages write it, passes. */
const SUPABASE_POOLER_HOST = new RegExp(String.raw`pooler${DOT}supabase${DOT}com(?![A-Za-z0-9-])`, 'i');
/**
 * supabase-js builds these WITHOUT a leading slash (`new URL('rest/v1', base)`), so the slash is not asked for: the segment
 * must start where a word starts. /latest/v1, /rest/v10 and /rest/v1beta pass.
 */
const API_PATHS = ['rest', 'auth', 'realtime', 'storage', 'functions', 'graphql'].map((name) => ({
    label: `the Supabase API path /${name}/v1`,
    re: new RegExp(String.raw`(?:${SLASH}|(?<![A-Za-z0-9_-]))${name}${SLASH}v1(?![A-Za-z0-9_-])`, 'i'),
}));

const CLIENT_ROLES = new Set(['anon', 'authenticated', 'service_role']);
/**
 * Dotted runs of three parts or more, taken whole (the lookbehind keeps a long run of one alphabet from being rescanned). A dot
 * is any of DOT's forms, so a key written with escaped dots (`\.` in a JSON string or a regex literal, \x2e, \u002e, %2e) is
 * still one run.
 */
const DOTTED_RUN = new RegExp(String.raw`(?<![A-Za-z0-9_-])[A-Za-z0-9_-]+(?:${DOT}[A-Za-z0-9_-]+){2,}`, 'gi');
const DOT_SPLIT = new RegExp(DOT, 'i');
/** The shortest middle that can matter: {"role":"anon"} is 20 characters of base64url. */
const MIN_JWT_MIDDLE = 16;

/** A JWT's middle that names one of Supabase's roles, or an issuer that is Supabase. */
function isSupabaseClaims(part) {
    if (part.length < MIN_JWT_MIDDLE) return false;
    let claims;
    try { claims = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')); } catch { return false; }
    if (!claims || typeof claims !== 'object') return false;
    return CLIENT_ROLES.has(claims.role) || (typeof claims.iss === 'string' && /supabase/i.test(claims.iss));
}

function holdsSupabaseJwt(text) {
    for (const [run] of text.matchAll(DOTTED_RUN)) {
        const parts = run.split(DOT_SPLIT);
        // Every part with one before it and one after it: a key behind a property access (`a.b.<jwt>`) is still found.
        for (let i = 1; i < parts.length - 1; i++) if (isSupabaseClaims(parts[i])) return true;
    }
    return false;
}

/** A key is never this short; a placeholder in a build environment ("test") would match half the bundle. */
const MIN_ENV_KEY = 16;
const ENV_KEYS = ['SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_AUTH_KEY'];

/** A value as it is compared: trimmed, and one pair of matching quotes around it taken off (a .env line written "..." or '...'). */
function unquoted(raw) {
    const value = (raw ?? '').trim();
    const m = /^(["'])([\s\S]*)\1$/.exec(value);
    return m ? m[2].trim() : value;
}

/** SUPABASE_URL's host as written, or the raw value when it is not a URL. */
function hostOf(value) {
    try { return new URL(value).host || value; } catch { return value; }
}

/**
 * What the environment adds under --compare-env: the exact host of SUPABASE_URL and the exact key values, compared and never
 * printed. A host with neither a dot nor a port (localhost, a compose service) is no address anyone outside can reach and
 * the app's own words hold it, so it is not compared.
 */
function environmentChecks(env) {
    const checks = [];
    const url = unquoted(env.SUPABASE_URL);
    const host = url ? hostOf(url).toLowerCase() : '';
    if (/[.:]/.test(host)) checks.push({ name: 'SUPABASE_URL', label: 'the host of SUPABASE_URL', found: (text) => text.toLowerCase().includes(host) });
    for (const name of ENV_KEYS) {
        const value = unquoted(env[name]);
        if (value.length >= MIN_ENV_KEY) checks.push({ name, label: `the value of ${name}`, found: (text) => text.includes(value) });
    }
    return checks;
}

const PATTERN_CHECKS = [
    { label: 'a Supabase publishable key (sb_publishable_)', found: (text) => PUBLISHABLE_KEY.test(text) },
    { label: 'a Supabase secret key (sb_secret_)', found: (text) => SECRET_KEY.test(text) },
    { label: 'a Supabase JWT key', found: holdsSupabaseJwt },
    { label: 'a Supabase host (supabase.co or supabase.in)', found: (text) => SUPABASE_HOST.test(text) },
    { label: 'a Supabase pooler host (pooler.supabase.com)', found: (text) => SUPABASE_POOLER_HOST.test(text) },
    ...API_PATHS.map(({ label, re }) => ({ label, found: (text) => re.test(text) })),
];

/** Every entry under `dir`, deepest last: `kind` is 'file' or 'other' (a link, a socket), which is never read. */
function* entries(dir, prefix = '') {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) yield* entries(path.join(dir, entry.name), rel);
        else yield { rel, kind: entry.isFile() ? 'file' : 'other' };
    }
}

/**
 * The scan's answer: how many files were read, what each finding is (file and pattern, never the match), what was compared.
 * `env` is null unless --compare-env asked for the environment's values.
 */
function scanBundle(dir, env) {
    const environment = env ? environmentChecks(env) : [];
    const checks = [...PATTERN_CHECKS, ...environment];
    const findings = [];
    let files = 0;
    for (const { rel, kind } of entries(dir)) {
        if (kind !== 'file') { findings.push({ file: rel, pattern: 'not a plain file, so not read' }); continue; }
        // One byte, one character: the patterns are ASCII and a picture's bytes must not cost more than their size.
        let text;
        try { text = readFileSync(path.join(dir, rel), 'latin1'); } catch { findings.push({ file: rel, pattern: 'could not be read' }); continue; }
        files++;
        for (const check of checks) if (check.found(text)) findings.push({ file: rel, pattern: check.label });
    }
    return { files, findings, compared: environment.map((c) => c.name) };
}

const COMPARE_ENV = '--compare-env';

function main() {
    const args = process.argv.slice(2);
    const unknown = args.filter((a) => a.startsWith('--') && a !== COMPARE_ENV);
    const folders = args.filter((a) => !a.startsWith('--'));
    if (unknown.length > 0 || folders.length > 1) {
        console.error(`Bundle scan: usage: node scripts/scanBundleForKeys.mjs [directory] [${COMPARE_ENV}]`);
        return 2;
    }
    const compare = args.includes(COMPARE_ENV);
    const dir = path.resolve(folders[0] ?? 'dist');
    let result;
    try { result = scanBundle(dir, compare ? process.env : null); } catch (e) {
        console.error(`Bundle scan: ${path.basename(dir)} could not be listed (${e?.code ?? 'error'}).`);
        return 1;
    }
    const { files, findings, compared } = result;
    for (const f of findings) console.error(`Bundle scan: ${f.file}: ${f.pattern}`);
    if (findings.length > 0) {
        console.error(`Bundle scan FAILED: ${findings.length} finding(s) in ${files} file(s). Nothing the browser is served may hold a Supabase key, host or API path.`);
        return 1;
    }
    if (files === 0) {
        console.error(`Bundle scan FAILED: ${path.basename(dir)} holds no file.`);
        return 1;
    }
    const values = !compare
        ? `values not compared: ${COMPARE_ENV} compares them where they are set`
        : compared.length ? `also compared with ${compared.join(', ')}` : 'the environment holds no Supabase value to compare';
    console.log(`Bundle scan: ${files} files, no Supabase key, host or API path (${values}).`);
    return 0;
}

// Always, with no "am I the main module" test: one that answered no (a checkout behind a link) would be a scan that passed
// by not running. Tests run it as the build does, as a command.
process.exitCode = main();
