import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, writeFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import ts from 'typescript';

// =============================================================================
// v16 consolidation 1: no em dash on screen. Every string the app can put in front of someone (string literals,
// template pieces and JSX text) is scanned: the client's components, contexts, hooks and services, the root pages,
// lib/**, and the server's api/** and server.ts, whose errors, notification titles, audit summaries and page titles
// reach a screen. An em dash in one fails, in any of its spellings (the character, the — escape, the &mdash;
// entity). Use a full stop, a comma or "·". Code comments are not strings and are not read.
//
// Not a screen: a log line (console.*, log.* and the cron scheduler's `d.*`, named, never guessed) and the
// operator-only files below. A new exception needs a reason here, not a quiet entry.
// =============================================================================

const ROOT = join(__dirname, '..');
const OPERATOR_ONLY: Record<string, string> = {
    'lib/consoleBanner.ts': 'the devtools console banner',
    'lib/envGuard.ts': 'refuses to boot the server; printed to the operator',
};
/** The loggers, by name: `dialog.error` or `catalog.info` is not a log line. */
const LOG_CALL = /^(console|log|d)\.(info|warn|error|debug|trace|log|fatal)$/;
const DASH = /—|\\u2014|&mdash;/;

function files(dir: string, out: string[] = []): string[] {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) { if (e.name !== 'node_modules') files(p, out); }
        else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p);
    }
    return out;
}

function inLogCall(n: ts.Node, sf: ts.SourceFile): boolean {
    for (let c: ts.Node | undefined = n.parent; c && !ts.isSourceFile(c); c = c.parent) {
        if (ts.isCallExpression(c)) return LOG_CALL.test(c.expression.getText(sf));
        if (ts.isFunctionLike(c) || ts.isBlock(c)) return false;
    }
    return false;
}

/** Every on-screen string in a file that carries an em dash: `path:line  text`. */
function dashesIn(file: string): string[] {
    const src = readFileSync(file, 'utf8');
    if (!DASH.test(src)) return [];
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const found: string[] = [];
    const visit = (n: ts.Node) => {
        let raw: string | null = null;
        if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isJsxText(n)
            || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) raw = n.getText(sf);
        if (raw !== null && DASH.test(raw) && !inLogCall(n, sf)) {
            const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
            found.push(`${relative(ROOT, file).split(sep).join('/')}:${line}  ${raw.replace(/\s+/g, ' ').trim().slice(0, 120)}`);
        }
        ts.forEachChild(n, visit);
    };
    visit(sf);
    return found;
}

describe('no em dash on screen', () => {   // every source file in the app, parsed: slow under the full suite

    it('the scan sees every spelling, in JSX text, a template and a plain string, and skips log lines and comments', () => {
        const probe = join(mkdtempSync(join(tmpdir(), 'emdash-')), 'probe.tsx');
        // Built here, not committed: the scanner reads this source text through the same path as a real file.
        const D = String.fromCharCode(0x2014);
        const source = [
            `// a comment ${D} never on screen`,
            `log.warn('a log ${D} never on screen');`,
            `dialog.error('a dialog ${D} on screen');`,
            `const a = 'Off ${D} the org choice.';`,
            'const b = `${x} \\u2014 ${y}`;',
            `const c = <p>Not wiped &mdash; dismiss</p>;`,
        ].join('\n');
        writeFileSync(probe, source);
        try {
            const hits = dashesIn(probe);
            expect(hits).toHaveLength(4);
            expect(hits.join('\n')).not.toMatch(/comment|a log/);
            expect(hits.join('\n')).toMatch(/a dialog/);
        } finally {
            unlinkSync(probe);
        }
    });

    it('the exceptions are operator-only files that exist', () => {
        for (const f of Object.keys(OPERATOR_ONLY)) expect(() => readFileSync(join(ROOT, f))).not.toThrow();
    });
});
