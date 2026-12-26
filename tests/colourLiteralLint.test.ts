// @vitest-environment node
import { describe, it, expect } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import noColourLiterals, { findColourLiterals } from '../eslint-rules/no-colour-literals.js';
import { COLOUR_LITERAL_LEDGER, COLOUR_LITERAL_GUARDED_PATHS } from '../eslint.config.js';
import { timeBudget } from './helpers/timeBudget';

// v16 Foundation 00 — the colour-literal rule, proven against the REAL eslint.config.js.
//
// Three things must hold or the design law is a comment: (1) the rule bites on every kind of
// literal at a guarded path, (2) it is silent on token-layer code and on the prose shapes
// that look like colours, and (3) the ratchet is honest — every guarded file is at severity
// ERROR (not merely configured: a later `off`/`warn` block for a sub-path is a silent hole),
// a ledger entry is still dirty (an exclusion cannot outlive its reason) and sits inside a
// guarded path (an exclusion outside the scope is dead weight), and the only literals that
// survive by inline directive are the documented lines — a block-level
// `eslint-disable` in a guarded file is "used", so --report-unused-disable-directives would
// never see it; linting with directives switched off does.

const RULE = 'myrsi/no-colour-literals';
const ROOT = process.cwd();
const abs = (rel: string) => path.join(ROOT, rel);
const rel = (file: string) => path.relative(ROOT, file).replace(/\\/g, '/');
const plugin = { myrsi: { rules: { 'no-colour-literals': noColourLiterals as never } } };

// The real config, exactly as `npm run lint` loads it.
const real = new ESLint({ cwd: ROOT });

// The rule forced on everywhere — the same shape scripts/colour-literal-debt.mjs uses.
const forcedConfig = [{
    files: ['**/*.{ts,tsx}'],
    languageOptions: { parser: tseslint.parser as never, parserOptions: { ecmaFeatures: { jsx: true }, sourceType: 'module' as const } },
    plugins: plugin,
    rules: { [RULE]: 'error' as const },
}];
const forced = new ESLint({ cwd: ROOT, overrideConfigFile: true, overrideConfig: forcedConfig });
// The same with inline directives ignored and the ledger out: what the source says before any disable. The one rule, not the
// real config's whole set, over 1,500 files (that the real config holds it at error on each is the ratchet's first test).
const seeThrough = new ESLint({ cwd: ROOT, overrideConfigFile: true, overrideConfig: [{ ignores: COLOUR_LITERAL_LEDGER }, ...forcedConfig], allowInlineConfig: false });

// The guarded paths WITHOUT the ledger — answers "would this file be guarded if it were clean?"
const guardedOnly = new ESLint({
    cwd: ROOT,
    overrideConfigFile: true,
    overrideConfig: [{ files: COLOUR_LITERAL_GUARDED_PATHS, plugins: plugin, rules: { [RULE]: 'error' } }],
});

const tokens = (messages: ESLint.LintResult['messages']) =>
    messages.filter((m) => m.ruleId === RULE).map((m) => m.message.match(/'([^']+)'/)?.[1] ?? m.message);

async function ruleHits(linter: ESLint, code: string, at: string): Promise<string[]> {
    const [result] = await linter.lintText(code, { filePath: abs(at) });
    return tokens(result.messages);
}

/** Every file the guarded globs match on disk today (the rule forced on, so the ledger does not hide any). */
async function guardedFiles(): Promise<string[]> {
    const files = (await forced.lintFiles(COLOUR_LITERAL_GUARDED_PATHS)).map((r) => rel(r.filePath)).sort();
    expect(files.length, 'the guarded globs matched nothing — check COLOUR_LITERAL_GUARDED_PATHS').toBeGreaterThan(50);
    return files;
}

const GUARDED = 'components/portal/__colour_probe.tsx';
const UNGUARDED = 'lib/__colour_probe.ts';

// The documented exception set, by file and by literal, in source order: colours that are data (the tactical board's element
// palette and the marks Konva paints; the parody site's two pinks and, since the member dashboard went light, the ink it writes
// on them, the dark console's ground, so its pill reads the same on both grounds). The board's own ink moved to
// board/boardInk.ts with the light finish: the dark row as it was, the neutral a mark falls back to (the Line tool's grey, now
// named there), and the light row's plate, its picked plate and its ink (the light selection sky is the dark one fitted, not a
// literal). Lines move; the literals and their count do not without a decision.
const DOCUMENTED_EXCEPTIONS: Record<string, string[]> = {
    'components/views/operations/board/TacticalBoard.tsx': [
        '#3b82f6', '#f59e0b', '#60a5fa', '#22c55e', '#e2e8f0', '#fb7185',
    ],
    'components/views/operations/board/boardInk.ts': [
        '#38bdf8', '#94a3b8', '#38bdf820', 'rgba(…)', '#0c4a6e', '#ffffff', 'rgba(…)', '#0c4a6e', '#ffffff',
    ],
    'components/shared/OnlyCitizensOverlay.tsx': ['#ec4899', '#d946ef', '#060a12'],
};

describe('myrsi/no-colour-literals — the rule bites at a guarded path', () => {
    it('reports a Tailwind palette class, with its variant prefix, and a bare hue-shade map value', async () => {
        expect(await ruleHits(real, `export const a = 'px-2 hover:bg-sky-500/10 text-slate-300'; export const m = { dot: 'sky-400' };`, GUARDED))
            .toEqual(['hover:bg-sky-500/10', 'text-slate-300', 'sky-400']);
    });

    it('reports a palette custom property and a template-literal chunk', async () => {
        expect(await ruleHits(real, 'export const s = `border-l-violet-400 ${1} var(--color-sky-400)`;', GUARDED))
            .toEqual(['border-l-violet-400', '--color-sky-400']);
    });

    it('reports hex (raw and %23-encoded), colour functions in any case, and white/black utilities', async () => {
        const code = `export const c = { a: '#0ea5e9', b: '#fff', c: 'rgba(14,165,233,0.15)', d: 'OKLCH(70% 0.1 250)', e: 'bg-white/5 text-black drop-shadow-black inset-shadow-white/10', f: "url(\\"data:image/svg+xml,%3Csvg fill='%2394a3b8'%3E\\")" };`;
        expect(await ruleHits(real, code, GUARDED)).toEqual(['#0ea5e9', '#fff', 'rgba(…)', 'oklch(…)', 'bg-white/5', 'text-black', 'drop-shadow-black', 'inset-shadow-white/10', '#94a3b8']);
    });

    it('reports a CSS colour keyword in a colour position — attribute, style key, declaration, gradient, arbitrary value', async () => {
        const code = [
            `export const A = () => <><path fill="white" stroke={'black'} /><span style={{ color: 'red', backgroundColor: 'RebeccaPurple' }} /></>;`,
            `export const s = ['color: white; border: 1px solid red', 'linear-gradient(to right, white, black)', 'bg-[white] text-[color:black]'];`,
        ].join('\n');
        expect(await ruleHits(real, code, GUARDED)).toEqual(['white', 'black', 'red', 'rebeccapurple', 'white', 'red', 'white', 'black', 'white', 'black']);
    });

    it('reports inside a JSX className attribute', async () => {
        const code = `export const C = () => <div className="rounded bg-slate-900 border border-white/10" />;`;
        expect(await ruleHits(real, code, GUARDED)).toEqual(['bg-slate-900', 'border-white/10']);
    });
});

describe('myrsi/no-colour-literals — silent where it must be', () => {
    it('token-layer code passes untouched', async () => {
        const code = `export const C = () => <div className="bg-panel text-ink border-line hover:bg-panel-2 text-accent bg-accent-soft text-ok bg-risk/10 border-warn/30 text-info bg-discord from-transparent to-ground" style={{ color: 'var(--sf-accent)', fill: 'currentColor', background: 'transparent' }} />;`;
        expect(await ruleHits(real, code, GUARDED)).toEqual([]);
    });

    it('prose that resembles a colour is not a colour', async () => {
        const code = `export const t = ['Ticket #1234', '&#8226;', '&#8888;', '&#0000;', '#anchor', 'text-whitespace-nowrap', 'bg-blackboard', 'shade-sky-5000', 'collab(x)', '#404 not found', 'the white paper', 'background-image: none', 'a 100%23 rise'];
export const C = () => <Chip tone="violet" variant="white" label="Black" />;`;
        expect(await ruleHits(real, code, GUARDED)).toEqual([]);
    });

    it('does not fire outside the guarded paths (the ratchet boundary, not a loophole)', async () => {
        const hits = await ruleHits(real, `export const a = 'bg-sky-500 #0ea5e9';`, UNGUARDED);
        expect(hits).toEqual([]);
        expect(await ruleHits(real, `export const a = 'bg-sky-500 #0ea5e9';`, GUARDED)).toHaveLength(2);
    });

    it('findColourLiterals is the same scanner the rule runs', () => {
        expect(findColourLiterals('hover:bg-sky-500/10 #fff RGB(0,0,0) text-white').map((h) => h.token))
            .toEqual(['hover:bg-sky-500/10', '#fff', 'rgb(…)', 'text-white']);
        expect(findColourLiterals('Ticket #1234 &#8226;')).toEqual([]);
    });
});

describe('the ratchet is honest', () => {
    it('every guarded file that is not in the ledger gets the rule at severity ERROR from the real config', async () => {
        const ledger = new Set(COLOUR_LITERAL_LEDGER);
        const files = (await guardedFiles()).filter((f) => !ledger.has(f));
        expect(files.length).toBeGreaterThan(50);
        const notError: string[] = [];
        for (const f of files) {
            const level = (await real.calculateConfigForFile(abs(f)))?.rules?.[RULE];
            if (!Array.isArray(level) || level[0] !== 2) notError.push(`${f} → ${JSON.stringify(level)}`);
        }
        expect(notError, 'a guarded file where the rule is off, warn, or missing — a sub-path block or an edited COLOUR_LITERAL_GUARDED_PATHS').toEqual([]);
    }, timeBudget(60_000));

    it('every ledger entry exists, sits inside a guarded path, and is excluded by the real config', async () => {
        for (const entry of COLOUR_LITERAL_LEDGER) {
            expect(fs.existsSync(abs(entry)), `${entry} is listed but does not exist — delete the line`).toBe(true);
            const wouldBeGuarded = (await guardedOnly.calculateConfigForFile(abs(entry)))?.rules?.[RULE];
            expect(wouldBeGuarded, `${entry} is outside every guarded path — the entry is dead weight`).toEqual([2]);
            const actual = (await real.calculateConfigForFile(abs(entry)))?.rules?.[RULE];
            expect(actual, `${entry} is in the ledger but the real config still applies the rule`).toBeUndefined();
        }
    });

    it('every ledger entry is STILL dirty — an exclusion cannot outlive its reason', async () => {
        if (COLOUR_LITERAL_LEDGER.length === 0) return; // the goal state: nothing left to excuse (lintFiles([]) would lint the cwd)
        const results = await forced.lintFiles(COLOUR_LITERAL_LEDGER.map(abs));
        expect(results.length).toBe(COLOUR_LITERAL_LEDGER.length);
        const clean = results.filter((r) => !r.messages.some((m) => m.ruleId === RULE)).map((r) => rel(r.filePath));
        expect(clean, 'these files are clean now — remove them from COLOUR_LITERAL_LEDGER so they are guarded').toEqual([]);
    }, timeBudget(60_000));

    it('with inline directives switched off, the only surviving literals in guarded files are the documented exceptions', async () => {
        const results = await seeThrough.lintFiles(COLOUR_LITERAL_GUARDED_PATHS);
        expect(results.length).toBeGreaterThan(50);
        const survivors: Record<string, string[]> = {};
        for (const r of results) {
            const hits = tokens(r.messages);
            if (hits.length) survivors[rel(r.filePath)] = hits;
        }
        expect(survivors, 'a literal is surviving by directive outside the documented lines').toEqual(DOCUMENTED_EXCEPTIONS);
        // …and under the real config (directives honoured) those same files are clean.
        for (const file of Object.keys(DOCUMENTED_EXCEPTIONS)) {
            const [r] = await real.lintFiles([abs(file)]);
            expect(tokens(r.messages), file).toEqual([]);
        }
    }, timeBudget(120_000));
});
