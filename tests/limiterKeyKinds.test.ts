import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// =============================================================================
// The bot door and the Stripe webhook counted refusals on the sender's address alone, and the senders are providers whose few shared addresses carry every
// org's deliveries, so one org's (or one Stripe account's) refusals held everyone's genuine traffic. This is the table of every limiter the server builds,
// in server.ts and in the factories it calls, each with the key it counts on. A new limiter fails here until it is named with its key; one that counts
// refusals only (skipSuccessfulRequests, the provider door's shape) on the address alone fails unless it is listed with its reason. The review found the
// bot door's read limiter (built in lib/commsBot/doorLimit.ts, which this census did not read) doing exactly that.
// =============================================================================

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const codeOf = (file: string) => readFileSync(path.join(ROOT, file), 'utf8')
    .replace(/\r\n/g, '\n')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line))
    .join('\n');
const SERVER = codeOf('server.ts');

type KeyKind = 'address' | 'address and door' | 'address, malformed signature headers only' | 'member' | 'member, else address' | 'none';
const KEY_KINDS: Readonly<Record<string, { key: KeyKind; why: string }>> = {
    statusLimiter: { key: 'address', why: 'counts every request; the closed and outage pages poll it, no provider sends it' },
    liveLimiter: { key: 'address', why: 'counts every stream open; a browser tab opens it, no provider' },
    publicLimiter: { key: 'address', why: 'counts every request to the public page read' },
    authActionLimiter: { key: 'address', why: 'counts every auth:* dispatch from a browser' },
    orgUploadLimiter: { key: 'address', why: 'counts every org upload' },
    partnerLimiter: { key: 'address', why: 'counts every call of a partner\'s server' },
    myrsiProofLimiter: { key: 'address', why: 'counts every request to the one answer a connect waits for' },
    swLimiter: { key: 'address', why: 'counts every service worker fetch' },
    ssrLimiter: { key: 'address', why: 'counts every page render' },
    apiLimiter: { key: 'member, else address', why: 'api/requestAllowance.ts: a verified session counts on its member' },
    discordInteractionAbortRelease: { key: 'none', why: 'gives an aborted delivery its slot back on the bot door limiter\'s store' },
    discordInteractionLimiter: { key: 'address and door', why: 'Discord sends every org\'s interactions from shared addresses: the door the body names' },
    livekitWebhookLimiter: { key: 'address and door', why: 'LiveKit Cloud sends every project\'s webhooks from shared addresses: a 401 counts at the path\'s org' },
    livekitWebhookRefusalLimiter: { key: 'address', why: 'counts every 401 at the LiveKit door, whatever door it names, at a ceiling above LiveKit Cloud\'s shared addresses' },
};

/** The factories server.ts calls, each limiter they build by its const, with its key. */
const FACTORY_KEY_KINDS: Readonly<Record<string, { key: KeyKind; why: string }>> = {
    'api/requestAllowance.ts:anyone': { key: 'address', why: 'counts every /api request with no counted member' },
    'api/requestAllowance.ts:pageMade': { key: 'address', why: 'counts every /api request another site\'s page made, with no counted member' },
    'api/requestAllowance.ts:member': { key: 'member', why: 'counts every request of a verified session' },
    'api/requestAllowance.ts:address': { key: 'address', why: 'counts every signed-in request at the address' },
    'lib/commsBot/doorLimit.ts:refusalLimiter': { key: 'address and door', why: 'server.ts\'s discordInteractionLimiter' },
};

/** A limiter on the address alone that counts only refusals, with its reason. Name one here to add it. */
const REFUSALS_ON_THE_ADDRESS: Readonly<Record<string, string>> = {
    livekitWebhookRefusalLimiter: 'counts every 401 at the LiveKit door (600 a minute), so an address that names a fresh door each time is bounded; '
        + 'every door refuses alike (no LiveKit, no org, a forged signature), so the count tells nobody which doors exist, and a signed delivery never counts',
};

type Limiter = { name: string; options: string; address: string };
const limitersIn = (code: string, address: (at: number) => string, prefix = ''): Limiter[] =>
    [...code.matchAll(/^\s*const (\w+) = rateLimit\((\{[\s\S]*?\})\);/gm)].map((m) => ({ name: prefix + m[1], options: m[2], address: address(m.index ?? 0) }));

/** The factory's address parameter: the one its caller passes clientIpKey as. */
const factoryParamAt = (code: string) => (at: number): string => {
    const signatures = [...code.slice(0, at).matchAll(/export function \w+\((\w+): \(req: Request\) => string\)/g)];
    return signatures.length ? signatures[signatures.length - 1][1] : '(none)';
};

/** Whether a limiter's key is the address and nothing else. */
const keyedOnTheAddressAlone = (l: Limiter): boolean => {
    const a = l.address;
    return new RegExp(`\\bkeyGenerator:\\s*${a}\\s*[,}\\n]`).test(l.options)
        || new RegExp(`\\bkeyGenerator:\\s*(?:async\\s*)?\\(\\s*req\\s*(?:,\\s*\\w+\\s*)?\\)\\s*=>\\s*${a}\\(\\s*req\\s*\\)\\s*[,}\\n]`).test(l.options)
        || (a === 'keyGenerator' && /\bkeyGenerator\s*[,}\n]/.test(l.options));
};

const FACTORY_FILES = [...new Set(Object.keys(FACTORY_KEY_KINDS).map((k) => k.split(':')[0]))];
const serverLimiters = limitersIn(SERVER, () => 'clientIpKey');
const factoryLimiters = FACTORY_FILES.flatMap((file) => {
    const code = codeOf(file);
    return limitersIn(code, factoryParamAt(code), `${file}:`);
});
const factories = [...SERVER.matchAll(/^const (?:\[([\w\s,]+)\]|(\w+)) = (\w+Limiters?|requestAllowance)\((\w+)\)/gm)]
    .map((m) => ({ names: (m[1] ?? m[2]).split(',').map((n) => n.trim()), factory: m[3], arg: m[4] }));

/** Every file under api/ and lib/ that builds a limiter (imports rateLimit itself from express-rate-limit). */
function filesBuildingLimiters(dir: string): string[] {
    return readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) return filesBuildingLimiters(rel);
        if (!/\.(ts|mjs|js)$/.test(e.name)) return [];
        return /import\s*\{[^}]*\brateLimit\b[^}]*\}\s*from\s*'express-rate-limit'/.test(codeOf(rel)) ? [rel] : [];
    });
}

describe('every limiter the server builds names the key it counts on', () => {
    it('finds the limiters it means to judge, and every rateLimit( is one of them', () => {
        expect(serverLimiters.length).toBeGreaterThan(5);
        expect(factories.flatMap((f) => f.names)).toEqual(expect.arrayContaining(['discordInteractionLimiter', 'apiLimiter']));
        expect((SERVER.match(/\brateLimit\(/g) ?? []).length, 'a rateLimit( that is not `const name = rateLimit({...});`').toBe(serverLimiters.length);
        for (const file of FACTORY_FILES) {
            const code = codeOf(file);
            expect((code.match(/\brateLimit\(/g) ?? []).length, `${file}: a rateLimit( that is not \`const name = rateLimit({...});\``)
                .toBe(factoryLimiters.filter((l) => l.name.startsWith(`${file}:`)).length);
        }
    });

    it('every file that builds a limiter is read here: a new one is added to the census', () => {
        expect([...filesBuildingLimiters('api'), ...filesBuildingLimiters('lib')].sort()).toEqual([...FACTORY_FILES].sort());
        // Each factory gets the server's address key, which the factory's own key is judged against.
        for (const f of factories) expect(f.arg, f.factory).toBe('clientIpKey');
    });

    it('the tables hold exactly the limiters built: a new one is named here with its key, a gone one leaves', () => {
        expect([...serverLimiters.map((l) => l.name), ...factories.flatMap((f) => f.names)].sort()).toEqual(Object.keys(KEY_KINDS).sort());
        expect(factoryLimiters.map((l) => l.name).sort()).toEqual(Object.keys(FACTORY_KEY_KINDS).sort());
    });

    it('an address-keyed limiter that counts only refusals is listed with its reason', () => {
        const all = [...serverLimiters, ...factoryLimiters];
        const unlisted = all
            .filter((l) => /skipSuccessfulRequests:\s*true/.test(l.options) && keyedOnTheAddressAlone(l))
            .map((l) => l.name)
            .filter((name) => !Object.hasOwn(REFUSALS_ON_THE_ADDRESS, name));
        expect(unlisted, 'a provider sends from shared addresses: count its refusals per door, or list the limiter with its reason').toEqual([]);
        const kinds: Record<string, { key: KeyKind }> = { ...KEY_KINDS, ...FACTORY_KEY_KINDS };
        for (const l of all) {
            if (kinds[l.name]?.key === 'address') expect(keyedOnTheAddressAlone(l), l.name).toBe(true);
            if (kinds[l.name]?.key === 'address and door') expect(keyedOnTheAddressAlone(l), l.name).toBe(false);
        }
        // A listed one is still what it claims: on the address, counting refusals only.
        for (const name of Object.keys(REFUSALS_ON_THE_ADDRESS)) {
            const l = all.find((x) => x.name === name);
            expect(l && /skipSuccessfulRequests:\s*true/.test(l.options) && keyedOnTheAddressAlone(l), name).toBe(true);
        }
    });

    it('the two provider doors mount their own limiters, and no address-keyed one beside them', () => {
        const limitersOf = (route: RegExp) => {
            const at = SERVER.search(route);
            expect(at, String(route)).toBeGreaterThan(-1);
            return (SERVER.slice(at, SERVER.indexOf('async (req, res)', at)).match(/\b\w+(?:Limiter|Release)\b/g) ?? []);
        };
        expect(limitersOf(/^app\.post\('\/api\/discord\/interactions\/:orgId'/m)).toEqual(['discordInteractionAbortRelease', 'discordInteractionLimiter']);
        // The LiveKit door counts every 401 on the address too, first, so a fresh door per request is still bounded.
        expect(limitersOf(/^app\.post\('\/api\/livekit\/webhook\/:orgId'/m)).toEqual(['livekitWebhookRefusalLimiter', 'livekitWebhookLimiter']);
        const onAddress = serverLimiters.find((l) => l.name === 'livekitWebhookRefusalLimiter')!;
        expect(onAddress.options).toMatch(/\bmax:\s*600\b/);
        expect(onAddress.options).toMatch(/requestWasSuccessful:\s*\(_req, res\) => res\.statusCode !== 401/);
    });
});
