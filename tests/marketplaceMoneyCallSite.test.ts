// @vitest-environment node
import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { ESLint } from 'eslint';

// =============================================================================
// The Marketplace writes money through ONE call site, against the REAL eslint.config.js
// =============================================================================
// Among the Marketplace's server files only lib/db/marketplace/money.ts may import the ledger spine
// (lib/db/ledgerSpine.ts), so every line goes through moneyLineFor's one table, on the acting org's own books,
// never confirmed. A second importer (the handlers, v15's writers, any file under lib/db/marketplace/, a new one
// included) fails lint, however the import is spelled. The operation-side ban (tests/opSideImportBan.test.ts) is
// unchanged beside it.

const ROOT = process.cwd();
const eslint = new ESLint({ cwd: ROOT });
const RULE = 'no-restricted-imports';

async function hits(code: string, at: string): Promise<string[]> {
    const [result] = await eslint.lintText(code, { filePath: path.join(ROOT, at) });
    return result.messages.filter((m) => m.ruleId === RULE).map((m) => `${m.ruleId}@${m.line}`);
}

const SPINE_IMPORTS = (rel: string) => [
    `import { postLedgerEntry } from '${rel}ledgerSpine.js';`,
    `import * as spine from '${rel}ledgerSpine';`,
    `export { withdrawReceivable } from '${rel}ledgerSpine.ts';`,
    'export const all = [postLedgerEntry, spine];',
].join('\n');

describe('only lib/db/marketplace/money.ts imports the ledger spine', () => {
    it.each([
        ['lib/db/marketplace/stages.ts', '../'],
        ['lib/db/marketplace/sides.ts', '../'],
        ['lib/db/marketplace/aSecondMoneyFile.ts', '../'],
        ['lib/db/marketplace.ts', './'],
        ['api/actions/marketplace.ts', '../../lib/db/'],
    ])('%s may not, however it is spelled', async (at, rel) => {
        expect(await hits(SPINE_IMPORTS(rel), at)).toEqual([`${RULE}@1`, `${RULE}@2`, `${RULE}@3`]);
    });

    it('lib/db/marketplace/money.ts may', async () => {
        expect(await hits(SPINE_IMPORTS('../'), 'lib/db/marketplace/money.ts')).toEqual([]);
    });

    it('the operation side is still banned beside it', async () => {
        expect(await hits("import { postLedgerEntry } from '../../lib/db/ledgerSpine.js';\nexport const p = postLedgerEntry;", 'api/actions/operations.ts')).toEqual([`${RULE}@1`]);
    });
});
