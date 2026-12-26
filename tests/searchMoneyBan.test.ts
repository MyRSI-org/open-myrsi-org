// @vitest-environment node
import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { ESLint } from 'eslint';

// =============================================================================
// A search writes nothing, money least of all. Against the REAL
// eslint.config.js: no file under lib/db/search/** (the shell, a kind, a new kind included) may import the ledger spine
// (postLedgerEntry), settlement or the treasury desk's module, however the import is spelled, nor the desk's writers by name
// from the lib/db barrel. What the kinds do import stays allowed: the barrel's readers and the Ledger's own reader.
// =============================================================================

const ROOT = process.cwd();
const eslint = new ESLint({ cwd: ROOT });
const RULE = 'no-restricted-imports';

async function hits(code: string, at: string): Promise<string[]> {
    const [result] = await eslint.lintText(code, { filePath: path.join(ROOT, at) });
    return result.messages.filter((m) => m.ruleId === RULE).map((m) => `${m.ruleId}@${m.line}`);
}

const WRITERS = (rel: string) => [
    `import { postLedgerEntry } from '${rel}ledgerSpine.js';`,
    `import * as spine from '${rel}ledgerSpine';`,
    `export { financesSwitchOn } from '${rel}ledgerSpine.ts';`,
    `import { settleOperation } from '${rel}settlement.js';`,
    `import { transferFunds } from '${rel}finances.js';`,
    `import { approveLedgerEntry } from '${rel}../db.js';`,
    'export const all = [postLedgerEntry, spine, settleOperation, transferFunds, approveLedgerEntry];',
].join('\n');

describe('lib/db/search never imports a money writer', () => {
    it.each([
        ['lib/db/search/run.ts', '../'],
        ['lib/db/search/recheck.ts', '../'],
        ['lib/db/search/kinds/ledger.ts', '../../'],
        ['lib/db/search/kinds/stock.ts', '../../'],
        ['lib/db/search/kinds/aNewKind.ts', '../../'],
        // The week writes nothing either: its shell and every kind under the same ban.
        ['lib/db/week/run.ts', '../'],
        ['lib/db/week/kinds/operation.ts', '../../'],
        ['lib/db/week/kinds/event.ts', '../../'],
        ['lib/db/week/kinds/aNewKind.ts', '../../'],
    ])('%s may not, however it is spelled', async (at, rel) => {
        expect(await hits(WRITERS(rel), at)).toEqual([`${RULE}@1`, `${RULE}@2`, `${RULE}@3`, `${RULE}@4`, `${RULE}@5`, `${RULE}@6`]);
    });

    it('what the kinds read stays importable: the barrel\'s readers and the Ledger\'s reader', async () => {
        const code = [
            "import { readRequestRowsById, searchRequestRows } from '../../../db.js';",
            "import { searchLedgerRows } from '../../financePosition.js';",
            'export const all = [readRequestRowsById, searchRequestRows, searchLedgerRows];',
        ].join('\n');
        expect(await hits(code, 'lib/db/search/kinds/request.ts')).toEqual([]);
    });

    it('the same imports outside lib/db/search are not this rule\'s', async () => {
        expect(await hits("import { approveLedgerEntry } from './db.js';\nexport const a = approveLedgerEntry;", 'lib/somewhere.ts')).toEqual([]);
    });
});

// The import ban cannot see a dynamic import(), so lib/db/search makes none, whatever it names.
describe('lib/db/search makes no dynamic import, and still holds there', () => {
    const SYNTAX = 'no-restricted-syntax';
    async function syntaxHits(code: string, at: string): Promise<number[]> {
        const [result] = await eslint.lintText(code, { filePath: path.join(ROOT, at) });
        return result.messages.filter((m) => m.ruleId === SYNTAX).map((m) => m.line);
    }

    it.each([['lib/db/search/run.ts', '../'], ['lib/db/search/kinds/aNewKind.ts', '../../'], ['lib/db/week/run.ts', '../'], ['lib/db/week/kinds/aNewKind.ts', '../../']])('%s: a dynamic import of a money writer, or of anything, is refused', async (at, rel) => {
        const code = [
            'export async function a() {',
            `    const spine = await import('${rel}ledgerSpine.js');`,
            `    const desk = await import(\`${rel}finances.js\`);`,
            `    const { approveLedgerEntry } = await import('${rel}../db.js');`,
            "    const name = 'settlement'; const s = await import(`../${name}.js`);",
            '    return [spine, desk, approveLedgerEntry, s];',
            '}',
        ].join('\n');
        expect(await syntaxHits(code, at)).toEqual([2, 3, 4, 5]);
    });

    it('a wildcard select is still refused under lib/db/search (the data layer\'s list rides along)', async () => {
        expect(await syntaxHits("export const q = (s: any) => s.from('users').select('*');", 'lib/db/search/kinds/aNewKind.ts')).toEqual([1]);
    });

    it('a dynamic import outside lib/db/search is not this rule\'s', async () => {
        expect(await syntaxHits("export const a = () => import('./ledgerSpine.js');", 'lib/db/somewhere.ts')).toEqual([]);
    });
});
