/**
 * The keyless browser: the browser program builds no channel at all. Live updates, the org's and the op board's, come over
 * our own server's streams (lib/liveClient.ts on GET /api/live and /api/live/board/<op>).
 *
 * The browser program is `tsc -p tsconfig.client.json --listFilesOnly` (what the build checks and ships), parsed with
 * TypeScript's own parser, so a comment or a string naming `.channel(` is never a site and a call split over lines is.
 *   - No `.channel(` call anywhere: DataCore's two org channels and the board's capability channel are gone, and a new
 *     one fails here.
 *   - No browser file names createClient, RealtimeClient or RealtimeChannel as code (a call, a `new`, an import under any
 *     local name, a type, a string in brackets): nothing that could open a channel is built or handed round.
 *   - No browser file opens a WebSocket of its own or names /realtime/v1, with or without its slash (supabase-js writes
 *     'realtime/v1'; a hand-rolled join would pass the rest).
 *   - No browser file calls `.send(` or `.httpSend(`: only the server publishes (lib/db/realtimePublish.ts).
 * That no browser file imports a Supabase package at all is tests/clientProgramBoundary.test.ts; that the built bundle
 * holds no Supabase path is tests/bundleKeyScan.test.ts. The org stream's behaviour is tests/liveClient.test.ts and tests/realtimePrivateChannelsClient.test.tsx.
 */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { timeBudget } from './helpers/timeBudget';

const ROOT = process.cwd();

interface Site { file: string; line: number; kind: 'channel' | 'send' | 'construct' }

/** The names a channel or a client is built from. */
const BUILDERS = new Set(['createClient', 'RealtimeClient', 'RealtimeChannel']);

function browserFiles(): string[] {
    return execFileSync(process.execPath, ['node_modules/typescript/lib/tsc.js', '-p', 'tsconfig.client.json', '--listFilesOnly'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
        .split(/\r?\n/).filter(Boolean).map((f) => path.relative(ROOT, f.trim()).replace(/\\/g, '/'))
        .filter((f) => !f.includes('node_modules/') && !f.endsWith('.d.ts') && /\.(tsx?|jsx?|mjs)$/.test(f));
}

function scriptKind(file: string): ts.ScriptKind {
    if (file.endsWith('.tsx')) return ts.ScriptKind.TSX;
    if (file.endsWith('.ts')) return ts.ScriptKind.TS;
    if (file.endsWith('.jsx')) return ts.ScriptKind.JSX;
    return ts.ScriptKind.JS;
}

/** Every realtime site in one file's source: `.channel(`, `.send(` / `.httpSend(`, and any use of a builder's name as code. */
function realtimeSites(file: string, text: string): Site[] {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
    const out: Site[] = [];
    const lineOf = (n: ts.Node) => source.getLineAndCharacterOfPosition(n.getStart(source)).line + 1;
    const visit = (n: ts.Node): void => {
        if (ts.isCallExpression(n)) {
            const callee = n.expression;
            const name = ts.isPropertyAccessExpression(callee) ? callee.name.text
                : ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression) ? callee.argumentExpression.text
                    : null;
            if (name === 'channel') out.push({ file, line: lineOf(n), kind: 'channel' });
            if (name === 'send' || name === 'httpSend') out.push({ file, line: lineOf(n), kind: 'send' });
        }
        // An identifier (a call, a `new`, an import or its type, a destructured name) or the same name in brackets.
        if ((ts.isIdentifier(n) && BUILDERS.has(n.text))
            || (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression) && BUILDERS.has(n.argumentExpression.text))) {
            out.push({ file, line: lineOf(n), kind: 'construct' });
        }
        ts.forEachChild(n, visit);
    };
    visit(source);
    return out;
}

/** A socket the browser would open itself: `new WebSocket(` (bare, or on window, globalThis or self), or any string or
 *  template part naming realtime/v1 (a hand-rolled phx_join or REST broadcast carries it, as does supabase-js's own URL). */
function socketSites(file: string, text: string): Array<{ file: string; line: number; what: string }> {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
    const out: Array<{ file: string; line: number; what: string }> = [];
    const lineOf = (n: ts.Node) => source.getLineAndCharacterOfPosition(n.getStart(source)).line + 1;
    const visit = (n: ts.Node): void => {
        if (ts.isNewExpression(n) && /^((window|globalThis|self)\.)?WebSocket$/.test(n.expression.getText(source))) {
            out.push({ file, line: lineOf(n), what: 'opens a WebSocket of its own' });
        }
        if ((ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) && /(?<![A-Za-z0-9_-])realtime\/v1(?![A-Za-z0-9_-])/i.test(n.text)) {
            out.push({ file, line: lineOf(n), what: 'names /realtime/v1' });
        }
        ts.forEachChild(n, visit);
    };
    visit(source);
    return out;
}

/** The scan's verdict over a file set: every fault, empty when the browser program holds. */
function scanFaults(files: Array<{ file: string; text: string }>): string[] {
    const faults: string[] = [];
    for (const { file, text } of files) {
        for (const sock of socketSites(file, text)) {
            faults.push(`${sock.file}:${sock.line}: the browser ${sock.what}; live updates come over our own streams`);
        }
        for (const site of realtimeSites(file, text)) {
            if (site.kind === 'send') faults.push(`${site.file}:${site.line}: the browser never sends on a channel`);
            else if (site.kind === 'construct') faults.push(`${site.file}:${site.line}: the browser builds no channel and no client to open one`);
            else faults.push(`${site.file}:${site.line}: the browser opens no realtime channel; live updates come over our own streams`);
        }
    }
    return faults;
}

describe('the browser program builds no channel at all', () => {
    it('holds no channel site, no client or channel builder, no send and no socket of its own', () => {
        const files = browserFiles();
        expect(files, 'the browser program listed no files').toContain('contexts/DataCoreContext.tsx');
        const faults = scanFaults(files.map((file) => ({ file, text: readFileSync(path.join(ROOT, file), 'utf8') })));
        expect(faults).toEqual([]);
    }, timeBudget(180_000));

    // The scan's own refusals, on synthetic files (so each is proved to bite, not just to pass today).
    const core = (body: string) => ({ file: 'contexts/DataCoreContext.tsx', text: body });
    const okCore = `
        const client = createLiveClient({ onRecover, onDegradedRead, onSessionEnd, onPlatformClosed });
        live.on('request_update', (payload) => callFetcher('requests'));`;
    // The two org channels and the board's capability channel.
    const oldCore = `
        const channelName = orgChannelTopic('base', org);
        const channelParams = orgChannelParams();
        const a = supabase.channel(channelName, channelParams);
        const staffChannelName = orgChannelTopic('staff', org);
        const b = supabase
            .channel(staffChannelName, channelParams);`;
    const oldBoard = { file: 'components/views/operations/board/TacticalBoard.tsx', text: 'const c = supabase.channel(name);' };

    it('passes the live client, and ignores a comment or a string naming .channel(', () => {
        const withProse = okCore + `\n// supabase.channel('db-changes-x'), createClient(url, key), /realtime/v1 in a comment\nconst s = "x.send(1), createClient(url), RealtimeClient";\ntype Kind = RealtimeChannelKind; const live = createLiveClient({}); const u = '/unrealtime/v1 realtime/v10';`;
        expect(scanFaults([core(withProse)])).toEqual([]);
    });

    it("refuses the org channels in DataCore and the board's channel: their signals come over our own streams", () => {
        const faults = scanFaults([core(oldCore), oldBoard]).join('\n');
        expect(faults).toMatch(/contexts\/DataCoreContext\.tsx:4: the browser opens no realtime channel/);
        expect(faults).toMatch(/contexts\/DataCoreContext\.tsx:6: the browser opens no realtime channel/);
        expect(faults).toMatch(/TacticalBoard\.tsx:1: the browser opens no realtime channel/);
    });

    it('refuses a new site anywhere, public or private', () => {
        const extra = { file: 'lib/somethingNew.ts', text: "export const x = (s: any) => s.channel('op-board-x');" };
        expect(scanFaults([core(okCore), extra]).join('\n')).toMatch(/lib\/somethingNew\.ts:1: the browser opens no realtime channel/);
    });

    it('refuses any browser send or httpSend', () => {
        const send = { file: 'components/Thing.tsx', text: "ch.send({ type: 'broadcast', event: 'new_request', payload: {} });" };
        const http = { file: 'hooks/useThing.ts', text: "await ch['httpSend']('x', {});" };
        const faults = scanFaults([core(okCore), send, http]).join('\n');
        expect(faults).toMatch(/components\/Thing\.tsx:1: the browser never sends/);
        expect(faults).toMatch(/hooks\/useThing\.ts:1: the browser never sends/);
    });

    it('refuses a channel or a client built by hand, under any spelling', () => {
        const forms: Array<[string, string]> = [
            ['called', "const c = createClient(url, key);"],
            ['called on a module', 'const c = kit.createClient(url, key);'],
            ['called in brackets', "const c = kit['createClient'](url, key);"],
            ['a split call', 'const c = kit\n  .createClient(url, key);'],
            ['imported under another name', "import { createClient as make } from './kit';"],
            ['taken apart', 'const { createClient: make } = kit;'],
            ['passed round', 'boot(createClient);'],
            ['a client', 'const c = new RealtimeClient(url, {});'],
            ['a client on a module', 'const c = new kit.RealtimeClient(url, {});'],
            ['a client in brackets', "const c = new kit['RealtimeClient'](url, {});"],
            ['a client as a type', 'let c: RealtimeClient | null = null;'],
            ['a channel', "const c = new RealtimeChannel('db-changes-x', {}, client);"],
            ['extended', 'class Mine extends RealtimeClient {}'],
        ];
        for (const [what, text] of forms) {
            expect(scanFaults([core(okCore), { file: 'lib/thing.ts', text }]).join('\n'), what).toMatch(/lib\/thing\.ts:\d: the browser builds no channel and no client to open one/);
        }
    });

    it('refuses a hand-rolled socket: new WebSocket( or a /realtime/v1 URL in a string or a template', () => {
        const ws = { file: 'lib/sock.ts', text: 'const w = new window.WebSocket(url);\nconst v = new WebSocket(u);' };
        const url = { file: 'hooks/useRaw.ts', text: "const u = `${base}/realtime/v1/websocket?apikey=${k}`;\nconst r = '/realtime/v1/api/broadcast';" };
        const bare = { file: 'lib/bare.ts', text: "const u = new URL('realtime/v1', base);" };
        const faults = scanFaults([core(okCore), ws, url, bare]).join('\n');
        expect(faults).toMatch(/lib\/sock\.ts:1: the browser opens a WebSocket/);
        expect(faults).toMatch(/lib\/sock\.ts:2: the browser opens a WebSocket/);
        expect(faults).toMatch(/hooks\/useRaw\.ts:1: the browser names \/realtime\/v1/);
        expect(faults).toMatch(/hooks\/useRaw\.ts:2: the browser names \/realtime\/v1/);
        expect(faults).toMatch(/lib\/bare\.ts:1: the browser names \/realtime\/v1/);
    });
});
