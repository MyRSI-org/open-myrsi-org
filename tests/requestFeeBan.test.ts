// @vitest-environment node
import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { ESLint } from 'eslint';

// =============================================================================
// Requests write money through ONE call site, against the REAL eslint.config.js
// =============================================================================
// Among the request side's server files only lib/db/requestFee.ts may import the ledger spine, so a completed job's fee is
// the one request line. A second importer (the handlers, lib/db/requests.ts, any lib/db/request*.ts, a new one included)
// fails lint however the import is spelled, and so does settlement, the desk, a desk or member writer off the barrel, a
// dynamic import, a treasury write or a finance function. The Fleet and Marketplace bans beside it are unchanged.

const ROOT = process.cwd();
const eslint = new ESLint({ cwd: ROOT });

async function all(code: string, at: string): Promise<string[]> {
    const [result] = await eslint.lintText(code, { filePath: path.join(ROOT, at) });
    return result.messages.map((m) => `${m.ruleId}@${m.line}`);
}

const SPINE_IMPORTS = (rel: string) => [
    `import { postLedgerEntry } from '${rel}ledgerSpine.js';`,
    `import * as spine from '${rel}ledgerSpine';`,
    `export { financesSwitchOn } from '${rel}ledgerSpine.ts';`,
    'export const all = [postLedgerEntry, spine];',
].join('\n');

describe('only lib/db/requestFee.ts imports the ledger spine', () => {
    it.each([
        ['lib/db/requests.ts', './'],
        ['lib/db/requestIntel.ts', './'],
        ['lib/db/requestASecondMoneyFile.ts', './'],
        ['api/actions/requests.ts', '../../lib/db/'],
    ])('%s may not, however it is spelled', async (at, rel) => {
        expect(await all(SPINE_IMPORTS(rel), at)).toEqual(['no-restricted-imports@1', 'no-restricted-imports@2', 'no-restricted-imports@3']);
    });

    it('lib/db/requestFee.ts may', async () => {
        expect(await all(SPINE_IMPORTS('./'), 'lib/db/requestFee.ts')).toEqual([]);
    });

    it('the Fleet ban is still beside it', async () => {
        expect(await all("import { postLedgerEntry } from './ledgerSpine.js';\nexport const p = postLedgerEntry;", 'lib/db/fleetRepairs.ts')).toEqual(['no-restricted-imports@1']);
    });
});

describe('nor any other way to money', () => {
    it.each([
        ['lib/db/requests.ts', './', '../db.js'],
        ['api/actions/requests.ts', '../../lib/db/', '../../lib/db.js'],
    ])('%s: settlement, the desk, a desk or member writer off the barrel, a dynamic import, a treasury write, a finance function', async (at, rel, barrel) => {
        const code = [
            `import { settleOperation } from '${rel}settlement.js';`,
            `import { transferFunds } from '${rel}finances';`,
            `import * as db from '${barrel}';`,
            `export const a = async () => (await import('${rel}ledgerSpine.js')).postLedgerEntry;`,
            "export const b = (s: { from: (t: string) => { insert: (r: object) => unknown; update: (r: object) => unknown; select: (c: string) => unknown } }) => [s.from('treasury_ledger_entries').insert({}), s.from('treasury_accounts').update({}), s.from('treasury_ledger_entries').select('id')];",
            'export const c = [settleOperation, transferFunds, db.approveLedgerEntry, db.submitDeposit];',
            "export const d = (s: { rpc: (f: string, a: object) => unknown }) => s.rpc('finance_approve_entry', {});",
        ].join('\n');
        expect(await all(code, at)).toEqual([
            'no-restricted-imports@1', 'no-restricted-imports@2', 'no-restricted-syntax@4',
            'no-restricted-syntax@5', 'no-restricted-syntax@5', 'no-restricted-properties@6', 'no-restricted-properties@6',
            'no-restricted-syntax@7',
        ]);
    });

    it('the data layer bans still hold in the request files (the syntax half carries them)', async () => {
        expect(await all("export const q = (s: { select: (c: string) => unknown }) => s.select('*');", 'lib/db/requests.ts')).toEqual(['no-restricted-syntax@1']);
    });
});
