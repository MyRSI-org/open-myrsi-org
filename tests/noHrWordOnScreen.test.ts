import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import ts from 'typescript';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// No "HR" on screen (a ratchet). The module is People Ops; the word HR is gone from every string the client can put in
// front of someone: string literals, template pieces and JSX text in components/, the app shells, the landing page and the
// top-level lib words. A log line, a class name, a test id, an import path and a code comment are not copy. The
// changelog's history is excepted (an old release said what it said): only its 16.0 card is read, and it is held rendered
// too (tests/peopleOpsHelp.test.tsx). FROZEN lists the ones that must stay, each with its reason; a new one fails here,
// and one that goes must leave the list (the count is exact).
// =============================================================================

const ROOT = join(__dirname, '..');
const DIRS = ['components'];
const FILES = ['App.tsx', 'DashboardApp.tsx',];
const HR = /(?<![-\w])HR(?![-\w])/;
const LOG_CALL = /^(console|log)\.(info|warn|error|debug|trace|log|fatal)$/;
const NOT_COPY_ATTR = /^(className|data-[\w-]+|id|htmlFor|key|role|type|name|icon|tone|variant|size)$/;
// The changelog's words live in its typed list (lib/changelog/releases.ts), read here as well.
const CHANGELOG = 'lib/changelog/releases.ts';
const CURRENT_RELEASE = '16.0.0';

/** The ones that stay, by file: how many, and why. */
const FROZEN: Readonly<Record<string, { count: number; reason: string }>> = Object.freeze({
    'lib/navManifest.ts': {
        count: 2,
        reason: "People Ops' search keywords ('HR hub', 'HR'): JumpTo matches them and never draws them, so typing the old name still finds the module.",
    },
});

function sources(): string[] {
    const out = FILES.map((f) => join(ROOT, f));
    const walk = (d: string) => {
        for (const e of readdirSync(d, { withFileTypes: true })) {
            if (e.isDirectory()) walk(join(d, e.name));
            else if (e.isFile() && /\.tsx?$/.test(e.name)) out.push(join(d, e.name));
        }
    };
    for (const d of DIRS) walk(join(ROOT, d));
    out.push(join(ROOT, CHANGELOG));
    for (const e of readdirSync(join(ROOT, 'lib'), { withFileTypes: true })) {
        if (e.isFile() && /\.tsx?$/.test(e.name)) out.push(join(ROOT, 'lib', e.name));
    }
    return out;
}

function notCopy(n: ts.Node, sf: ts.SourceFile): boolean {
    for (let c: ts.Node | undefined = n.parent; c && !ts.isSourceFile(c); c = c.parent) {
        if (ts.isImportDeclaration(c) || ts.isExportDeclaration(c)) return true;
        if (ts.isJsxAttribute(c)) return NOT_COPY_ATTR.test(c.name.getText(sf));
        if (ts.isCallExpression(c) && LOG_CALL.test(c.expression.getText(sf))) return true;
        if (ts.isFunctionLike(c) || ts.isBlock(c)) return false;
    }
    return false;
}

/** Inside a changelog card for an older release (its history). */
function inHistory(n: ts.Node, sf: ts.SourceFile): boolean {
    for (let c: ts.Node | undefined = n.parent; c && !ts.isSourceFile(c); c = c.parent) {
        // A line inside a release(version, ...) call: history unless it is the current release.
        if (ts.isCallExpression(c) && c.expression.getText(sf) === 'release') {
            const version = c.arguments[0];
            return !(version && ts.isStringLiteral(version) && version.text === CURRENT_RELEASE);
        }
    }
    return false;
}

/** Every on-screen string naming HR: `path:line  text`. */
function hrIn(file: string): string[] {
    const rel = relative(ROOT, file).split(sep).join('/');
    const src = readFileSync(file, 'utf8');
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const found: string[] = [];
    const visit = (n: ts.Node) => {
        if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isJsxText(n) || ts.isTemplateHead(n)
            || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) && !notCopy(n, sf) && !(rel === CHANGELOG && inHistory(n, sf))) {
            const text = ts.isJsxText(n) ? n.getText(sf) : (n as ts.LiteralLikeNode).text;
            if (HR.test(text)) found.push(`${rel}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}  ${text.trim().slice(0, 80)}`);
        }
        ts.forEachChild(n, visit);
    };
    visit(sf);
    return found;
}

describe('no "HR" on screen', () => {
    it('the detector: HR as a word in copy, never a class, a key, a log line, hr_ / -hr tokens or another word', () => {
        const probe = (src: string) => {
            const sf = ts.createSourceFile('probe.tsx', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
            const hits: string[] = [];
            const visit = (n: ts.Node) => {
                if ((ts.isStringLiteral(n) || ts.isJsxText(n)) && !notCopy(n, sf)) {
                    const text = ts.isJsxText(n) ? n.getText(sf) : n.text;
                    if (HR.test(text)) hits.push(text.trim());
                }
                ts.forEachChild(n, visit);
            };
            visit(sf);
            return hits;
        };
        expect(probe(`const a = <p className="HR">Ask HR.</p>; const b = 'hr_update'; const c = 'HRS'; log.warn('HR fail'); const d = 'X-HR';`)).toEqual(['Ask HR.']);
    });

    it('the history is excepted, the current card is read', () => {
        const sf = ts.createSourceFile('c.ts', `const x = [release('${CURRENT_RELEASE}', 't', null, [line({ lead: 'A' })]), release('15.6.0', 't', null, [line({ lead: 'B' })])];`, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
        const texts: Array<[string, boolean]> = [];
        const visit = (n: ts.Node) => { if (ts.isStringLiteral(n) && /^[AB]$/.test(n.text)) texts.push([n.text, inHistory(n, sf)]); ts.forEachChild(n, visit); };
        visit(sf);
        expect(texts).toEqual([['A', false], ['B', true]]);
    });

    // A scan of the whole source tree: it outgrew vitest's 5 s default under a full gate's load.
    it('nothing names HR on screen but the frozen few, each counted exactly', () => {
        const files = sources();
        expect(files.length).toBeGreaterThan(500);
        const found = files.flatMap(hrIn);
        const byFile = new Map<string, number>();
        for (const f of found) { const file = f.split(':')[0]; byFile.set(file, (byFile.get(file) ?? 0) + 1); }
        const unexpected = found.filter((f) => !FROZEN[f.split(':')[0]]);
        expect(unexpected).toEqual([]);
        for (const [file, { count, reason }] of Object.entries(FROZEN)) {
            expect(reason.length, file).toBeGreaterThan(20);
            expect(byFile.get(file) ?? 0, `${file}: the frozen count is exact (lower it when one goes)`).toBe(count);
        }
    }, timeBudget(60_000));
});
