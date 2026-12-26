#!/usr/bin/env node
/**
 * Colour-literal debt tally — where the v16 token-layer ratchet can move next.
 *
 * Runs the `myrsi/no-colour-literals` rule (eslint-rules/no-colour-literals.js) over the
 * WHOLE client tree — ignoring the guarded-path scoping and the ledger in eslint.config.js —
 * and prints one line per directory: files, files with at least one literal, literal count.
 * A directory with 0 dirty files can be added to COLOUR_LITERAL_GUARDED_PATHS; a file that
 * has dropped to 0 must leave COLOUR_LITERAL_LEDGER (the lint test insists).
 *
 * USAGE
 *   node scripts/colour-literal-debt.mjs                 # per-directory tally
 *   node scripts/colour-literal-debt.mjs components/portal   # one subtree, per file
 *   DETAIL=1 node scripts/colour-literal-debt.mjs components/portal   # …with every hit
 *
 * Reads source only — no network, no env, nothing written.
 */
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import path from 'node:path';
import noColourLiterals from '../eslint-rules/no-colour-literals.js';

const CLIENT_TREE = ['components/**/*.{ts,tsx}', 'contexts/**/*.{ts,tsx}', 'hooks/**/*.{ts,tsx}', 'services/**/*.{ts,tsx}', '*.tsx'];
const subtree = process.argv[2];
const targets = subtree ? [`${subtree.replace(/\/+$/, '')}/**/*.{ts,tsx}`] : CLIENT_TREE;
const perFile = Boolean(subtree);
const detail = Boolean(process.env.DETAIL);

const eslint = new ESLint({
    overrideConfigFile: true,
    overrideConfig: [{
        files: ['**/*.{ts,tsx}'],
        languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true }, sourceType: 'module' } },
        plugins: { myrsi: { rules: { 'no-colour-literals': noColourLiterals } } },
        rules: { 'myrsi/no-colour-literals': 'error' },
    }],
});

const results = await eslint.lintFiles(targets);
const groups = new Map();
for (const r of results) {
    const rel = path.relative(process.cwd(), r.filePath).replace(/\\/g, '/');
    const hits = r.messages.filter((m) => m.ruleId === 'myrsi/no-colour-literals');
    // Group by the file's real directory — never collapsed, so a clean leaf such as
    // components/shared/ui/surface shows as clean instead of vanishing into its parent.
    const key = perFile ? rel : (path.posix.dirname(rel) === '.' ? '(root)' : path.posix.dirname(rel));
    const g = groups.get(key) || { files: 0, dirty: 0, literals: 0 };
    g.files += 1;
    if (hits.length) g.dirty += 1;
    g.literals += hits.length;
    groups.set(key, g);
    if (detail) for (const m of hits) console.log(`${rel}:${m.line}:${m.column}  ${m.message.match(/'([^']+)'/)?.[1] ?? ''}`);
}

const rows = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]));
const width = Math.max(...rows.map(([k]) => k.length), 9);
console.log(`\n${'directory'.padEnd(width)}  files  dirty  literals`);
for (const [key, g] of rows) console.log(`${key.padEnd(width)}  ${String(g.files).padStart(5)}  ${String(g.dirty).padStart(5)}  ${String(g.literals).padStart(8)}`);
const clean = rows.filter(([, g]) => g.dirty === 0).map(([k]) => k);
const total = rows.reduce((n, [, g]) => n + g.literals, 0);
console.log(`\n${total} literals in ${rows.reduce((n, [, g]) => n + g.dirty, 0)} of ${results.length} files.`);
if (!perFile) console.log(`Clean directories: ${clean.length ? clean.join(', ') : '(none)'}`);
console.log('');
