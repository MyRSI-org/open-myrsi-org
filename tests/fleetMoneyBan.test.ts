// @vitest-environment node
import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { ESLint } from 'eslint';

// =============================================================================
// Fleet writes money through ONE call site, against the REAL eslint.config.js
// =============================================================================
// Among Fleet's server files only lib/db/fleetMoney.ts may import the ledger spine (lib/db/ledgerSpine.ts), so a repair's
// charge is the one Fleet line: a pending withdrawal, once, after the every-status read. A second importer (the handlers,
// any lib/db/fleet*.ts, a new one included, the fleet clock, the pure lib/fleet/**) fails lint, however the import is
// spelled. The operation and Marketplace bans beside it are unchanged.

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
    `export { financesSwitchOn } from '${rel}ledgerSpine.ts';`,
    'export const all = [postLedgerEntry, spine];',
].join('\n');

describe('only lib/db/fleetMoney.ts imports the ledger spine', () => {
    it.each([
        ['lib/db/fleetRepairs.ts', './'],
        ['lib/db/fleetLoans.ts', './'],
        ['lib/db/fleetRepairReads.ts', './'],
        ['lib/db/fleetASecondMoneyFile.ts', './'],
        ['lib/db/sweeps/fleet.ts', '../'],
        ['lib/fleet/repairs.ts', '../db/'],
        ['api/actions/fleet.ts', '../../lib/db/'],
    ])('%s may not, however it is spelled', async (at, rel) => {
        expect(await hits(SPINE_IMPORTS(rel), at)).toEqual([`${RULE}@1`, `${RULE}@2`, `${RULE}@3`]);
    });

    it('lib/db/fleetMoney.ts may', async () => {
        expect(await hits(SPINE_IMPORTS('./'), 'lib/db/fleetMoney.ts')).toEqual([]);
    });

    it('the operation and Marketplace bans are still beside it', async () => {
        expect(await hits("import { postLedgerEntry } from '../../lib/db/ledgerSpine.js';\nexport const p = postLedgerEntry;", 'api/actions/operations.ts')).toEqual([`${RULE}@1`]);
        expect(await hits("import { postLedgerEntry } from '../ledgerSpine.js';\nexport const p = postLedgerEntry;", 'lib/db/marketplace/stages.ts')).toEqual([`${RULE}@1`]);
    });
});

describe('nor any other way to money: settlement, the desk, a desk writer off the barrel, a dynamic import, a treasury write', () => {
    async function all(code: string, at: string): Promise<string[]> {
        const [result] = await eslint.lintText(code, { filePath: path.join(ROOT, at) });
        return result.messages.map((m) => `${m.ruleId}@${m.line}`);
    }
    it.each([
        ['lib/db/fleetRepairs.ts', './', '../db.js'],
        ['lib/db/sweeps/fleet.ts', '../', '../../db.js'],
        ['api/actions/fleet.ts', '../../lib/db/', '../../lib/db.js'],
    ])('%s', async (at, rel, barrel) => {
        const code = [
            `import { settleOperation } from '${rel}settlement.js';`,
            `import { transferFunds } from '${rel}finances';`,
            `import * as db from '${barrel}';`,
            `export const a = async () => (await import('${rel}ledgerSpine.js')).postLedgerEntry;`,
            `export const b = (s: { from: (t: string) => { insert: (r: object) => unknown; update: (r: object) => unknown; select: (c: string) => unknown } }) => [s.from('treasury_ledger_entries').insert({}), s.from('treasury_accounts').update({}), s.from('treasury_ledger_entries').select('id')];`,
            'export const c = [settleOperation, transferFunds, db.approveLedgerEntry];',
            `export const d = async () => (await import('${rel}fleetNotices.js')).hullLabelOf;`,
        ].join('\n');
        expect(await all(code, at)).toEqual([
            'no-restricted-imports@1', 'no-restricted-imports@2', 'no-restricted-syntax@4',
            'no-restricted-syntax@5', 'no-restricted-syntax@5', 'no-restricted-properties@6',
        ]);
    });

    it('a member money writer off the barrel and a finance or treasury database function are held too', async () => {
        const code = [
            "import * as db from '../db.js';",
            'export const a = [db.submitWithdrawal, db.submitDeposit];',
            "export const b = (s: { rpc: (f: string, a: object) => unknown }) => [s.rpc('finance_approve_entry', {}), s.rpc('finance_settle_operation', {}), s.rpc('fleet_end_loan', {})];",
        ].join('\n');
        expect(await all(code, 'lib/db/fleetRepairs.ts')).toEqual(['no-restricted-properties@2', 'no-restricted-properties@2', 'no-restricted-syntax@3', 'no-restricted-syntax@3']);
    });

    it('a dynamic import or a treasury write in the pure lib/fleet/** too', async () => {
        const code = "export const a = async () => (await import('../db/finances.js')).readLedger;\nexport const b = (s: { from: (t: string) => { upsert: (r: object) => unknown } }) => s.from('treasury_ledger_entries').upsert({});";
        expect(await all(code, 'lib/fleet/repairs.ts')).toEqual(['no-restricted-syntax@1', 'no-restricted-syntax@2']);
    });

    it('the Marketplace ban holds the same doors: settlement, a desk or member writer off the barrel, a dynamic import, a treasury write, a finance function', async () => {
        const code = [
            "import { settleOperation } from '../settlement.js';",
            "import * as db from '../../db.js';",
            'export const a = [settleOperation, db.submitWithdrawal, db.approveLedgerEntry];',
            "export const b = async () => (await import('../ledgerSpine.js')).postLedgerEntry;",
            "export const c = (s: { from: (t: string) => { insert: (r: object) => unknown }; rpc: (f: string, a: object) => unknown }) => [s.from('treasury_ledger_entries').insert({}), s.rpc('finance_approve_entry', {})];",
        ].join('\n');
        expect(await all(code, 'lib/db/marketplace/stages.ts')).toEqual([
            'no-restricted-imports@1', 'no-restricted-properties@3', 'no-restricted-properties@3',
            'no-restricted-syntax@4', 'no-restricted-syntax@5', 'no-restricted-syntax@5',
        ]);
        expect(await all(code, 'lib/db/marketplace/money.ts')).toEqual([]);
        expect(await all("export const q = (s: { select: (c: string) => unknown }) => s.select('*');", 'lib/db/marketplace.ts')).toEqual(['no-restricted-syntax@1']);
    });

    it('the data layer bans still hold in the Fleet files (the syntax half carries them)', async () => {
        expect(await all("export const q = (s: { select: (c: string) => unknown }) => s.select('*');", 'lib/db/fleetRepairs.ts')).toEqual(['no-restricted-syntax@1']);
    });
});
