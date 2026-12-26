import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import { isNoRefusal, releaseSlotOnAbort } from '../lib/refusalCounting';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// How server.ts puts its limits and its body readers together. Express runs what is registered in the order it is
// registered, so a route above the shared `/api` limit has none of it, and the Discord bot's route has to sit there: its
// signature covers the bytes as sent, so nothing may read the body first. Nothing else in the suite sees that order.

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER_TS_RAW = readFileSync(path.join(HERE, '..', 'server.ts'), 'utf8');

/** server.ts with every comment replaced by spaces of the same length, so a note that names a limiter is not taken for one. */
function blankComments(src: string): string {
    let out = '';
    let state: 'code' | 'line' | 'block' | 'sq' | 'dq' | 'tpl' = 'code';
    for (let i = 0; i < src.length; i++) {
        const c = src[i];
        const d = src[i + 1];
        if (state === 'code') {
            if (c === '/' && d === '/') { state = 'line'; out += '  '; i++; continue; }
            if (c === '/' && d === '*') { state = 'block'; out += '  '; i++; continue; }
            if (c === "'") state = 'sq';
            else if (c === '"') state = 'dq';
            else if (c === '`') state = 'tpl';
            out += c;
            continue;
        }
        if (state === 'line') { if (c === '\n') { state = 'code'; out += c; } else out += ' '; continue; }
        if (state === 'block') {
            if (c === '*' && d === '/') { state = 'code'; out += '  '; i++; continue; }
            out += c === '\n' ? '\n' : ' ';
            continue;
        }
        if (c === '\\') { out += c + (d ?? ''); i++; continue; }
        if ((state === 'sq' && c === "'") || (state === 'dq' && c === '"') || (state === 'tpl' && c === '`')) state = 'code';
        out += c;
    }
    return out;
}

const SERVER_TS = blankComments(SERVER_TS_RAW);

/**
 * Top-level arguments of the call whose opening `(` is at `openIdx`, in order.
 *
 * Express applies the middleware in ONE registration in argument order, so the
 * ORDER is the security property: `app.post(path, handler, limiter)` type-checks,
 * reads as limited, and never limits anything, because the handler answers first.
 * Splitting the arguments is what lets the assertions below see that.
 */
function callArgs(src: string, openIdx: number): string[] {
    const args: string[] = [];
    let depth = 0;
    let start = openIdx + 1;
    let quote: string | null = null;
    for (let i = openIdx; i < src.length; i++) {
        const c = src[i];
        if (quote) {
            if (c === '\\') { i++; continue; }
            if (c === quote) quote = null;
            continue;
        }
        if (c === "'" || c === '"' || c === '`') { quote = c; continue; }
        if (c === '(' || c === '[' || c === '{') { depth++; continue; }
        if (c === ')' || c === ']' || c === '}') {
            depth--;
            if (depth === 0) { args.push(src.slice(start, i).trim()); return args; }
            continue;
        }
        if (c === ',' && depth === 1) { args.push(src.slice(start, i).trim()); start = i + 1; }
    }
    return args;
}

/** An argument that ANSWERS the request: everything after it is dead middleware. */
const isHandlerArg = (a: string) => /=>/.test(a) || /^(async\s+)?function\b/.test(a);
/** A bare identifier ending in `limiter`/`Limiter`: not a mention inside something else. */
const isLimiterArg = (a: string) => /^[A-Za-z_$][\w$]*$/.test(a) && /[Ll]imiter$/.test(a);

describe('server.ts limiter wiring', () => {
    const globalMountIdx = SERVER_TS.search(/^app\.use\('\/api', apiLimiter\);/m);
    const rawBodyIdx = SERVER_TS.search(/^app\.post\('\/api\/discord\/interactions\/:orgId'/m);

    /**
     * `app.<verb>('/api…', …)` registrations above the global limiter mount.
     *
     * `tail` is the rest of the registration, not just the rest of the LINE: a
     * multi-line mount (the csp-report parser spans four) would otherwise be judged on
     * its opening line alone.
     */
    const apiRoutesBeforeGlobal = [...SERVER_TS.slice(0, globalMountIdx)
        .matchAll(/^app\.(get|post|put|patch|delete|all|use)\(\s*'(\/api[^']*)'/gm)]
        .map(m => {
            const open = SERVER_TS.indexOf('(', m.index!);
            const args = callArgs(SERVER_TS, open);
            const rest = args.slice(1);
            return {
                at: m.index!,
                verb: m[1].toUpperCase(),
                path: m[2],
                route: `${m[1].toUpperCase()} ${m[2]}`,
                args: rest,
                limiterAt: rest.findIndex(isLimiterArg),
                handlerAt: rest.findIndex(isHandlerArg),
            };
        });

    /**
     * A parser mount is not a route: it reads a body and calls next(), and the route itself, further down, is limited.
     * These stand above the shared parsers because the first parser to see a body is the only limit there is.
     * Narrow on purpose: `app.use` alone, with nothing after the path but one express parser. A handler still counts as a route.
     */
    const isParserMount = (r: { verb: string; args: string[] }) =>
        r.verb === 'USE'
        && r.args.length === 1
        // A parser may be wrapped in declaredWithin(limit, type, parser) (api/importBody.ts: a declared length over its limit is
        // refused before reading); the wrapper is still the parser and nothing else.
        && /^(?:declaredWithin\(\s*[^,()]+,\s*[^,()]+,\s*)?express\.(json|urlencoded|raw|text)\(/.test(r.args[0])
        && !isHandlerArg(r.args[0]);

    it('finds the statements it means to check', () => {
        expect(globalMountIdx, 'global /api limiter mount not found').toBeGreaterThan(-1);
        expect(rawBodyIdx, 'the Discord route not found').toBeGreaterThan(-1);
        // Guards the guard: if this scan ever comes back empty the assertions below
        // are vacuous, which is exactly how the first version of this test stayed
        // green while the limiter it was protecting had been deleted.
        expect(apiRoutesBeforeGlobal.map(r => r.route)).toContain('POST /api/discord/interactions/:orgId');
    });

    it('gives every /api route registered ahead of the global limiter its own limiter', () => {
        const unlimited = apiRoutesBeforeGlobal
            .filter(r => r.limiterAt === -1 && !isParserMount(r))
            .map(r => r.route);
        expect(
            unlimited,
            'A route registered before the global /api limiter is NOT covered by it ' +
            '(Express runs middleware in registration order). Give it a dedicated ' +
            'limiter, or move it below the global mount if it does not need the raw body.',
        ).toEqual([]);
    });

    it('every exempted parser mount has a real, limited route beneath the global mount', () => {
        // The exemption is only sound because the endpoint itself is registered later
        // and so IS rate-limited. Without this, `app.use('/api/x', express.json(…))`
        // would be a way to introduce an /api path the limiter never sees.
        const orphans = apiRoutesBeforeGlobal
            .filter(isParserMount)
            .filter(r => !new RegExp(`^app\\.(get|post|put|patch|delete|all)\\(\\s*'${r.path}'`, 'm')
                .test(SERVER_TS.slice(globalMountIdx)))
            .map(r => r.path);
        expect(
            orphans,
            'a body-parser mounted above the global limiter with no route below it: ' +
            'either it is dead, or the endpoint escaped the limiter:\n  ' + orphans.join('\n  '),
        ).toEqual([]);
    });

    it('the parser-mount exemption recognises the real mounts, and only those', () => {
        // Guard the guard, both ways: if isParserMount stopped matching, the test above
        // would go red on a correct server; if it over-matched, a genuine unlimited
        // route could slip through as "just a parser".
        const exempted = apiRoutesBeforeGlobal.filter(isParserMount).map(r => r.path).sort();
        expect([...new Set(exempted)]).toEqual(['/api/csp-report', '/api/realtime-health']);
        expect(isParserMount({ verb: 'USE', args: ['(req, res, next) => { res.end(); }'] })).toBe(false);
        expect(isParserMount({ verb: 'POST', args: ["express.json({ limit: '2kb' })"] })).toBe(false);
        // The gap the old predicate left: its comment promised "a tail consisting
        // SOLELY of an express.json/… call", but it only checked that the tail STARTED
        // with one. A handler smuggled in after the parser was exempted as a parser.
        expect(
            isParserMount({ verb: 'USE', args: ["express.json({ limit: '2kb' })", '(req, res) => res.json(secrets)'] }),
            'a parser followed by a handler is a ROUTE, and needs a limiter',
        ).toBe(false);
    });

    it('puts the limiter AHEAD of the handler, where Express will actually run it', () => {
        // `app.post(path, handler, limiter)` compiles, reads as limited, and limits
        // nothing: Express runs one registration's middleware in argument order and
        // the handler ends the request first. Checking only that a limiter is PRESENT
        // cannot see that, which is why the position is asserted rather than the
        // membership.
        const misordered = apiRoutesBeforeGlobal
            .filter(r => r.limiterAt !== -1 && r.handlerAt !== -1 && r.limiterAt > r.handlerAt)
            .map(r => `${r.route}: limiter is argument ${r.limiterAt + 2}, after the handler at ${r.handlerAt + 2}`);
        expect(misordered, 'a limiter after the handler never runs:\n  ' + misordered.join('\n  ')).toEqual([]);

        // Guard the guard: the Discord route must actually be one of the routes examined,
        // with a limiter positioned before its handler, or the filter above is vacuous.
        const discord = apiRoutesBeforeGlobal.find(r => r.path === '/api/discord/interactions/:orgId');
        expect(discord, 'the Discord route not among the scanned registrations').toBeDefined();
        expect(discord!.limiterAt, 'the Discord route carries no limiter argument').toBeGreaterThanOrEqual(0);
        expect(discord!.handlerAt, 'the Discord route has no handler argument').toBeGreaterThanOrEqual(0);
        expect(discord!.limiterAt).toBeLessThan(discord!.handlerAt);
    });

    it('mounts the beacon parsers ABOVE the global ones: the invariant the whole fix rests on', () => {
        // A second parser does not read a stream the first one consumed, so a small limit mounted below the shared parser
        // never runs and the shared one's far larger limit is the real one.
        const globalJson = SERVER_TS.search(/\(cap === 'member' \? jsonMember : jsonAnyone\)\(req, res, next\)/);
        expect(globalJson, 'global json parser not found: anchor has gone stale').toBeGreaterThan(-1);
        // No route reads a form but the two browser reports; a form parser mounted anywhere else would read it for every route.
        expect(SERVER_TS.search(/^const urlAnyone = (?:declaredWithin\([^\n]*?)?express\.urlencoded\(/m), 'a global urlencoded parser is back').toBe(-1);
        const urlMounts = [...SERVER_TS.matchAll(/app\.use\(([^)]*?)express\.urlencoded\(/g)].map((m) => (/^\s*'[^']*'/.exec(m[1]) ?? [''])[0].trim());
        expect(urlMounts, 'a form parser is mounted off a beacon path').toEqual(["'/api/realtime-health'", "'/api/csp-report'"]);

        const mounts = apiRoutesBeforeGlobal.filter(isParserMount);
        expect(mounts.length, 'no path-mounted beacon parsers found').toBeGreaterThan(0);
        // EACH MOUNT'S OWN OFFSET, not an indexOf by path: two mounts share each path
        // (json + urlencoded), and looking the path up by name finds whichever comes
        // first: so moving ONE of them below the globals would go unnoticed. That is
        // exactly the regression this pins.
        for (const m of mounts) {
            expect(m.at, `${m.path} is mounted BELOW the global json parser, so its cap is inert`)
                .toBeLessThan(globalJson);
        }
    });

    it('caps BOTH content-type families on each exempted path', () => {
        // body-parser skips: without consuming: a request whose Content-Type its
        // `type` does not match. So a JSON-only mount left the global
        // `express.urlencoded` as the first parser to see a form-encoded body on these
        // paths: 64kb unauthenticated, 10mb with a session, against intended caps of
        // 2kb and 16kb. Verified against express 5.2.1 at the time: a 50KB
        // form-encoded POST reached the handler in full while the same 50KB as JSON
        // was 413'd. Both parsers, or the cap is not a cap.
        const parsers = new Map<string, Set<string>>();
        for (const r of apiRoutesBeforeGlobal.filter(isParserMount)) {
            const kind = /express\.(json|urlencoded|raw|text)\(/.exec(r.args[0])![1];
            if (!parsers.has(r.path)) parsers.set(r.path, new Set());
            parsers.get(r.path)!.add(kind);
        }
        const missing = [...parsers.entries()]
            .filter(([, kinds]) => !(kinds.has('json') && kinds.has('urlencoded')))
            .map(([p, kinds]) => `${p}: only ${[...kinds].join(', ')}`);
        expect(parsers.size, 'no path-mounted parsers found: anchor has gone stale').toBeGreaterThan(0);
        expect(
            missing,
            'a path mount that caps only one content-type family leaves the other on the ' +
            'global 64kb/10mb parser:\n  ' + missing.join('\n  '),
        ).toEqual([]);
    });

    it('declares clientIpKey before the first route that uses it (TDZ guard)', () => {
        const declIdx = SERVER_TS.search(/^const clientIpKey = /m);
        expect(declIdx, 'clientIpKey declaration not found').toBeGreaterThan(-1);
        expect(
            declIdx,
            'clientIpKey is a const: any limiter defined above its declaration throws ' +
            'a TDZ ReferenceError at BOOT, and nothing imports server.ts to catch it.',
        ).toBeLessThan(rawBodyIdx);
    });

    it('mounts no body parser ahead of the Discord route, so the raw body survives', () => {
        const parserMounts = [...SERVER_TS.matchAll(
            /^app\.use\([^\r\n]*(?:express\.(?:json|urlencoded)|jsonAnyone|jsonMember|urlAnyone)[^\r\n]*/gm,
        )].map(m => ({ idx: m.index as number, text: m[0].trim().slice(0, 80) }));
        expect(parserMounts.length, 'no body-parser mount found: anchor has gone stale').toBeGreaterThan(0);
        const ahead = parserMounts.filter(p => p.idx < rawBodyIdx).map(p => p.text);
        expect(
            ahead,
            'Discord\'s signature covers the bytes as sent; a body ' +
            'parser mounted ahead of this route breaks every command.',
        ).toEqual([]);
    });
});

describe('what the Discord door counts', () => {
    it('a refusal counts; an answer, a fault of ours and the limit\'s own 429 do not', () => {
        const counted = [200, 204, 302, 400, 401, 404, 429, 500, 503].filter((statusCode) => !isNoRefusal({} as Request, { statusCode } as Response));
        expect(counted).toEqual([400, 401, 404]);
    });

    it('a caller that goes away gives its place back once, and only inside its window', () => {
        const taken = (over: { ended?: boolean; resetTime?: Date }) => {
            const back: string[] = [];
            const res = Object.assign(new EventEmitter(), { writableEnded: over.ended ?? false });
            const next = vi.fn();
            void releaseSlotOnAbort({ decrement: (key: string) => { back.push(key); } })(
                { rateLimit: { key: 'door', resetTime: over.resetTime ?? new Date(Date.now() + 60_000) } } as unknown as Request, res as unknown as Response, next);
            expect(next).toHaveBeenCalledTimes(1);
            res.emit('close');
            res.emit('close');
            return back;
        };
        expect(taken({})).toEqual(['door']);
        expect(taken({ ended: true })).toEqual([]);
        expect(taken({ resetTime: new Date(Date.now() - 1) })).toEqual([]);
    });
});
