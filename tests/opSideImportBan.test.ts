// @vitest-environment node
import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { ESLint } from 'eslint';

// =============================================================================
// The operation side never reaches a treasury writer, against the REAL eslint.config.js
// =============================================================================
// Every `operation:*` action passes the op-owner bypass in api/services.ts: the op's creator reaches
// it holding no permission. Settling, ledger posting and the desk's verdicts are therefore
// `finance:*` actions, and the modules that write money (lib/db/ledgerSpine.ts, lib/db/settlement.ts,
// lib/db/finances.ts) may not be imported by the op handlers or the op data layer. The lib/db barrel
// may not re-export the spine or settlement (`export * from` is an import to the rule); it does
// re-export lib/db/finances.ts for the finance handlers, so in api/actions/operations.ts, which reads
// the barrel, the desk's writers are banned by name as barrel members.

const ROOT = process.cwd();
const eslint = new ESLint({ cwd: ROOT });
const RULE = 'no-restricted-imports';
const PROPS = 'no-restricted-properties';

async function hits(code: string, at: string, rules: string[] = [RULE]): Promise<string[]> {
    const [result] = await eslint.lintText(code, { filePath: path.join(ROOT, at) });
    return result.messages.filter((m) => m.ruleId !== null && rules.includes(m.ruleId)).map((m) => `${m.ruleId}@${m.line}`);
}

describe('the import ban bites where it must', () => {
    it('api/actions/operations.ts may not import either writer, however it is spelled', async () => {
        const got = await hits([
            "import { settleOperation } from '../../lib/db/settlement.js';",
            "import { postLedgerEntry } from '../../lib/db/ledgerSpine.js';",
            "import * as spine from '../../lib/db/ledgerSpine';",
            "export { getSettlementPreview } from '../../lib/db/settlement.ts';",
            'export const all = [settleOperation, postLedgerEntry, spine];',
        ].join('\n'), 'api/actions/operations.ts');
        expect(got).toEqual([`${RULE}@1`, `${RULE}@2`, `${RULE}@3`, `${RULE}@4`]);
    });

    it('api/actions/operations.ts may not import the desk\'s writers from lib/db/finances, however it is spelled', async () => {
        const got = await hits([
            "import { transferFunds } from '../../lib/db/finances.js';",
            "import * as fin from '../../lib/db/finances';",
            "export { approveLedgerEntry } from '../../lib/db/finances.ts';",
            "import { reverseLedgerEntry } from './finances.js';",
            'export const all = [transferFunds, fin, reverseLedgerEntry];',
        ].join('\n'), 'api/actions/operations.ts');
        expect(got).toEqual([`${RULE}@1`, `${RULE}@2`, `${RULE}@3`, `${RULE}@4`]);
    });

    it('api/actions/operations.ts may not call a desk writer through the lib/db barrel, under any alias or spelling', async () => {
        const got = await hits([
            "import * as db from '../../lib/db.js';",
            "import * as store from '../../lib/db.js';",
            'export const a = () => db.transferFunds;',
            'export const b = () => db.approveLedgerEntry;',
            'export const c = () => db.rejectLedgerEntry;',
            'export const d = () => db.reverseLedgerEntry;',
            'export const e = () => db.recordAdjustment;',
            "export const f = () => store['transferFunds'];",
            'const { approveLedgerEntry } = db;',
            'export const g = approveLedgerEntry;',
            'export const w = () => db.withdrawOwnLedgerEntry;',
        ].join('\n'), 'api/actions/operations.ts', [RULE, PROPS]);
        expect(got).toEqual([`${PROPS}@3`, `${PROPS}@4`, `${PROPS}@5`, `${PROPS}@6`, `${PROPS}@7`, `${PROPS}@8`, `${PROPS}@9`, `${PROPS}@11`]);
    });

    it('lib/db/ops.ts may not import either writer, or the desk\'s', async () => {
        const got = await hits([
            "import { markReceivablePaid } from './ledgerSpine.js';",
            "import { resolvePayoutsOwedIfDone } from './settlement.js';",
            "import { recordAdjustment } from './finances.js';",
            'export const all = [markReceivablePaid, resolvePayoutsOwedIfDone, recordAdjustment];',
        ].join('\n'), 'lib/db/ops.ts');
        expect(got).toEqual([`${RULE}@1`, `${RULE}@2`, `${RULE}@3`]);
    });

    it("the split's basis (041), which the op side reads, may not import a writer either", async () => {
        expect(await hits([
            "import { postLedgerEntry } from './ledgerSpine.js';",
            "import { settleOperation } from './settlement';",
            "import { transferFunds } from './finances.js';",
            'export const all = [postLedgerEntry, settleOperation, transferFunds];',
        ].join('\n'), 'lib/db/splitBasis.ts')).toEqual([`${RULE}@1`, `${RULE}@2`, `${RULE}@3`]);
        expect(await hits([
            "import { settleOperation } from '../db/settlement.js';",
            "import { postLedgerEntry } from '../db/ledgerSpine.js';",
            'export const all = [settleOperation, postLedgerEntry];',
        ].join('\n'), 'lib/operations/splitBasis.ts')).toEqual([`${RULE}@1`, `${RULE}@2`]);
    });

    it('the lib/db barrel may not re-export either writer', async () => {
        const got = await hits([
            "export * from './db/settlement.js';",
            "export * from './db/ledgerSpine.js';",
        ].join('\n'), 'lib/db.ts');
        expect(got).toEqual([`${RULE}@1`, `${RULE}@2`]);
    });
});

// The request fee is money too. Booked only at a request's completion (lib/db/requestFee.ts through lib/db/requests.ts),
// so the op side may not import its module, call its writers off the barrel, import any money module dynamically, write a
// treasury table or call a finance or treasury database function.
const SYNTAX = 'no-restricted-syntax';
describe('the request fee is held from the op side too', () => {
    it('no op-side file may import the request fee module, however it is spelled', async () => {
        expect(await hits([
            "import { bookRequestFee } from '../../lib/db/requestFee.js';",
            "import * as fee from '../../lib/db/requestFee';",
            'export const all = [bookRequestFee, fee];',
        ].join('\n'), 'api/actions/operations.ts')).toEqual([`${RULE}@1`, `${RULE}@2`]);
        expect(await hits("import { bookRequestFee } from './requestFee.js';\nexport const a = bookRequestFee;", 'lib/db/ops.ts')).toEqual([`${RULE}@1`]);
        expect(await hits("import { bookRequestFee } from '../db/requestFee.ts';\nexport const a = bookRequestFee;", 'lib/operations/splitBasis.ts')).toEqual([`${RULE}@1`]);
    });

    it('api/actions/operations.ts may not reach a request writer that books the fee through the barrel', async () => {
        expect(await hits([
            "import * as db from '../../lib/db.js';",
            'export const a = () => db.updateRequestStatus;',
            "export const b = () => db['completeRequest'];",
            'const { bookRequestFee } = db;',
            'export const c = bookRequestFee;',
        ].join('\n'), 'api/actions/operations.ts', [RULE, PROPS])).toEqual([`${PROPS}@2`, `${PROPS}@3`, `${PROPS}@4`]);
    });

    it('a dynamic import of a money module, a treasury write and a finance function are held on every op-side file', async () => {
        const code = [
            "export const a = () => import('../../lib/db/requestFee.js');",
            "export const b = () => import('./settlement');",
            "export const c = (s: any) => s.from('treasury_ledger_entries').insert({ amount: 1 });",
            "export const d = (s: any) => s.rpc('finance_settle_operation', {});",
        ].join('\n');
        for (const at of ['api/actions/operations.ts', 'lib/db/ops.ts', 'lib/db/splitBasis.ts', 'lib/operations/splitBasis.ts']) {
            expect(await hits(code, at, [SYNTAX]), at).toEqual([`${SYNTAX}@1`, `${SYNTAX}@2`, `${SYNTAX}@3`, `${SYNTAX}@4`]);
        }
    });

    it("the op side's own data-layer selectors still hold beside it (rule options do not merge)", async () => {
        expect(await hits("export const q = (s: any) => s.from('operations').select('*');", 'lib/db/ops.ts', [SYNTAX])).toEqual([`${SYNTAX}@1`]);
    });

    it('reads stay open: a treasury read and the request fee read are not held', async () => {
        expect(await hits([
            "export const r = (s: any) => s.from('treasury_ledger_entries').select('id');",
            "import * as db from '../../lib/db.js';",
            'export const f = () => db.requestFeeStateOf;',
        ].join('\n'), 'api/actions/operations.ts', [RULE, PROPS, SYNTAX])).toEqual([]);
    });
});

describe('the ban stays narrow', () => {
    it('the pure settlement planner and the ledger vocabulary stay importable from the op side', async () => {
        const got = await hits([
            "import { buildSettlementPlan } from '../settlementPlan.js';",
            "import { OP_COST_TO_LEDGER_CATEGORY } from '../ledger.js';",
            'export const all = [buildSettlementPlan, OP_COST_TO_LEDGER_CATEGORY];',
        ].join('\n'), 'lib/db/ops.ts', [RULE, PROPS]);
        expect(got).toEqual([]);
    });

    it('api/actions/operations.ts still reads the barrel and its other members', async () => {
        const got = await hits([
            "import * as db from '../../lib/db.js';",
            'export const all = [db.getOperations, db.getLedgerEntry, db.verifyOperationAccess];',
        ].join('\n'), 'api/actions/operations.ts', [RULE, PROPS]);
        expect(got).toEqual([]);
    });

    it('the barrel still re-exports lib/db/finances for the finance handlers', async () => {
        expect(await hits("export * from './db/finances.js';", 'lib/db.ts')).toEqual([]);
    });

    it('the finance handlers, which hold the finance:* gate, may import and call all of them', async () => {
        const got = await hits([
            "import * as db from '../../lib/db.js';",
            "import { settleOperation } from '../../lib/db/settlement.js';",
            "import { postLedgerEntry } from '../../lib/db/ledgerSpine.js';",
            "import { transferFunds } from '../../lib/db/finances.js';",
            'export const all = [settleOperation, postLedgerEntry, transferFunds, db.approveLedgerEntry, db.recordAdjustment];',
        ].join('\n'), 'api/actions/finances.ts', [RULE, PROPS]);
        expect(got).toEqual([]);
    });
});

describe('the real files are clean', () => {
    it('api/actions/operations.ts, lib/db/ops.ts, lib/db.ts and the split basis reach no treasury writer today', async () => {
        const files = ['api/actions/operations.ts', 'lib/db/ops.ts', 'lib/db.ts', 'lib/db/splitBasis.ts', 'lib/operations/splitBasis.ts'];
        const results = await eslint.lintFiles(files.map((f) => path.join(ROOT, f)));
        expect(results).toHaveLength(5);
        for (const r of results) expect(r.messages.filter((m) => m.ruleId === RULE || m.ruleId === PROPS), r.filePath).toEqual([]);
    });
});
