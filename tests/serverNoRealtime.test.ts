/**
 * The server uses Supabase Realtime for nothing. Every org signal and every board delta goes to the live relay's hub
 * (lib/db/realtimePublish.ts, lib/db/ops.ts), so no server file calls `.channel(` or `httpSend`, builds a RealtimeClient
 * or RealtimeChannel, or names a /realtime/v1 path: no Realtime message quota is spent, and no server key rides a Realtime
 * URL (the board's old channel put it in a query string).
 *
 * The server program is `tsc -p tsconfig.server.json --listFilesOnly` (what `build:server` compiles), plus server.ts,
 * parsed with TypeScript's own parser, so a comment naming `.channel(` is never a site and a call split over lines is.
 * The behaviour (a signal reaches the hub and nothing is posted) is tests/realtimePrivateChannels.test.ts.
 */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { timeBudget } from './helpers/timeBudget';

const ROOT = process.cwd();

function serverFiles(): string[] {
    return execFileSync(process.execPath, ['node_modules/typescript/lib/tsc.js', '-p', 'tsconfig.server.json', '--listFilesOnly'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
        .split(/\r?\n/).filter(Boolean).map((f) => path.relative(ROOT, f.trim()).replace(/\\/g, '/'))
        .filter((f) => !f.includes('node_modules/') && !f.endsWith('.d.ts') && /\.(tsx?|jsx?|mjs)$/.test(f));
}

/** Every Realtime use in one file: a `.channel(`, `.removeChannel(` or `httpSend(` call, a RealtimeClient or RealtimeChannel
 *  built, or a string or template part naming /realtime/v1. */
function realtimeUses(file: string, text: string): string[] {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const out: string[] = [];
    const at = (n: ts.Node) => `${file}:${source.getLineAndCharacterOfPosition(n.getStart(source)).line + 1}`;
    const visit = (n: ts.Node): void => {
        if (ts.isCallExpression(n)) {
            const callee = n.expression;
            const name = ts.isPropertyAccessExpression(callee) ? callee.name.text
                : ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression) ? callee.argumentExpression.text
                    : ts.isIdentifier(callee) ? callee.text : null;
            if (name === 'channel' || name === 'removeChannel') out.push(`${at(n)}: opens or holds a Realtime channel`);
            if (name === 'httpSend') out.push(`${at(n)}: sends on a Realtime channel`);
        }
        if (ts.isNewExpression(n) && /\bRealtime(Channel|Client)$/.test(n.expression.getText(source))) {
            out.push(`${at(n)}: builds a Realtime client or channel`);
        }
        if ((ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) && n.text.includes('/realtime/v1')) {
            out.push(`${at(n)}: names a /realtime/v1 path`);
        }
        ts.forEachChild(n, visit);
    };
    visit(source);
    return out;
}

describe('the server uses Supabase Realtime for nothing', () => {
    it('no server file opens a channel, sends on one, builds a Realtime client or names /realtime/v1', () => {
        const files = serverFiles();
        expect(files, 'the server program listed no files').toContain('lib/db/realtimePublish.ts');
        expect(files).toContain('lib/db/ops.ts');
        const uses = [...files, 'server.ts']
            .flatMap((file) => realtimeUses(file, readFileSync(path.join(ROOT, file), 'utf8')));
        expect(uses).toEqual([]);
    }, timeBudget(180_000));

    // The scan's own refusals, on synthetic files (each proved to bite, not just to pass today).
    it("refuses the board's old capability channel and the old REST post", () => {
        const board = "await supabase.channel(name).httpSend('board_element_update', payload);\nsupabase.removeChannel(c);";
        const post = "const res = await fetch(`${url}/realtime/v1/api/broadcast`, { method: 'POST' });\nexport const P = '/realtime/v1/api/broadcast';";
        const uses = [...realtimeUses('lib/db/common.ts', board), ...realtimeUses('lib/db/realtimePublish.ts', post)].join('\n');
        expect(uses).toMatch(/lib\/db\/common\.ts:1: opens or holds a Realtime channel/);
        expect(uses).toMatch(/lib\/db\/common\.ts:1: sends on a Realtime channel/);
        expect(uses).toMatch(/lib\/db\/common\.ts:2: opens or holds a Realtime channel/);
        expect(uses).toMatch(/lib\/db\/realtimePublish\.ts:1: names a \/realtime\/v1 path/);
        expect(uses).toMatch(/lib\/db\/realtimePublish\.ts:2: names a \/realtime\/v1 path/);
    });

    it('refuses a hand-built client or channel, and a bracketed call', () => {
        const built = "const c = new RealtimeClient(url, {});\nconst d = new RealtimeChannel('x', {}, c);\nawait ch['httpSend']('x', {});";
        const uses = realtimeUses('lib/thing.ts', built).join('\n');
        expect(uses).toMatch(/lib\/thing\.ts:1: builds a Realtime client/);
        expect(uses).toMatch(/lib\/thing\.ts:2: builds a Realtime client/);
        expect(uses).toMatch(/lib\/thing\.ts:3: sends on a Realtime channel/);
    });

    it('ignores a comment or prose naming them', () => {
        expect(realtimeUses('lib/ok.ts', "// supabase.channel('x').httpSend()\nconst why = 'no channel( here';")).toEqual([]);
    });
});
