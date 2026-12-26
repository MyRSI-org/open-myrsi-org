import { describe, it, expect } from 'vitest';
import type { FinancesOverview, LedgerEntry, LedgerEntryPage } from '../types';
import { LEDGER_CATEGORIES, LEDGER_CATEGORY_WORDS, LEDGER_UNSORTED_WORD } from '../lib/ledger';
import {
    LEDGER_STATUS_WORDS, buildDeskView, describeLedgerSource, deskVerbs, ledgerCategoryWord,
    ledgerEntryReversible, ledgerRowLabels, requestsBadgeCount,
} from '../lib/ledgerSourceLine';
import { stageMoneySourceId } from '../lib/marketplace';

// =============================================================================
// How a ledger row reads, and which rows the treasury desk shows
// =============================================================================

const OP = '11111111-1111-4111-8111-111111111111';
const HIDDEN_OP = '22222222-2222-4222-8222-222222222222';

let seq = 0;
const at = (minute: number) => new Date(Date.UTC(2026, 8, 20, 12, minute)).toISOString();

function entry(over: Partial<LedgerEntry> = {}): LedgerEntry {
    seq += 1;
    return {
        id: `e-${String(seq).padStart(4, '0')}`,
        organizationId: 'org-1',
        accountId: 1,
        entryType: 'deposit',
        amount: 1000,
        status: 'pending',
        memo: null,
        counterpartyUserId: null,
        counterpartyText: null,
        category: null,
        source: null,
        sourceId: null,
        operationUuid: null,
        relatedInventoryId: null,
        relatedEntryId: null,
        transferGroupId: null,
        createdByUserId: 7,
        approvedByUserId: null,
        approvedAt: null,
        notes: null,
        createdAt: at(seq % 50),
        updatedAt: at(seq % 50),
        ...over,
    };
}

const opNames = new Map([[OP, 'Halo Sweep']]);
const operationName = (uuid: string) => opNames.get(uuid) ?? null;

describe('describeLedgerSource: the op is named only from the viewer\'s own op list', () => {
    it('names an operation the viewer can see', () => {
        const e = entry({ source: 'operation', sourceId: OP, operationUuid: OP, category: 'payout', entryType: 'payout', amount: -5 });
        expect(describeLedgerSource(e, { operationName })).toBe('Halo Sweep');
    });

    it('an op the server sent but the viewer\'s list lacks is "An earlier operation", never its id', () => {
        const e = entry({ source: 'operation', sourceId: HIDDEN_OP, operationUuid: HIDDEN_OP });
        const line = describeLedgerSource(e, { operationName });
        expect(line).toBe('An earlier operation');
        expect(line).not.toContain(HIDDEN_OP);
    });

    it('with no op list at all it still names nothing', () => {
        const e = entry({ source: 'operation', sourceId: OP, operationUuid: OP });
        expect(describeLedgerSource(e)).toBe('An earlier operation');
    });

    it('a purged op (FK cleared operation_uuid, source id kept) says it was deleted', () => {
        const e = entry({ source: 'operation', sourceId: OP, operationUuid: null });
        expect(describeLedgerSource(e, { operationName })).toBe('An operation that has since been deleted');
    });

    it('a withheld op reads as restricted, never as deleted, though the server removed its link', () => {
        const e = entry({
            source: 'operation', sourceId: null, operationUuid: null, operationWithheld: true,
            entryType: 'payout', amount: -500, category: 'payout',
        });
        expect(describeLedgerSource(e, { operationName })).toBe('A restricted operation');
        // The three op words stay distinct.
        const words = new Set([
            describeLedgerSource(e, { operationName }),
            describeLedgerSource(entry({ source: 'operation', sourceId: OP, operationUuid: null }), { operationName }),
            describeLedgerSource(entry({ source: 'operation', sourceId: HIDDEN_OP, operationUuid: HIDDEN_OP }), { operationName }),
        ]);
        expect(words.size).toBe(3);
    });

    it('a blank name in the list does not count as a name', () => {
        const e = entry({ source: 'operation', sourceId: OP, operationUuid: OP });
        expect(describeLedgerSource(e, { operationName: () => '   ' })).toBe('An earlier operation');
    });

    it('a hand-written entry has no source line; a module entry names the module', () => {
        expect(describeLedgerSource(entry())).toBeNull();
        expect(describeLedgerSource(entry({ source: 'fleet', sourceId: 'ship:9' }))).toBe('Fleet');
        expect(describeLedgerSource(entry({ source: 'marketplace', sourceId: 'contract:4' }))).toBe('Marketplace');
        // A stage's line, and an unwinding leg of it, name the module and nothing of the trade.
        const stage = stageMoneySourceId('cc000000-0000-4000-8000-000000000001', 912);
        expect(describeLedgerSource(entry({ source: 'marketplace', sourceId: stage }))).toBe('Marketplace');
        expect(describeLedgerSource(entry({ source: 'marketplace', sourceId: `${stage}:refund` }))).toBe('Marketplace');
    });
});

describe('ledgerRowLabels: who a row is about', () => {
    const settler = { id: 50, name: 'Quartermaster Rhee', avatarUrl: '', rsiHandle: '' };
    const payee = { id: 3, name: 'Ander Kraus', avatarUrl: '', rsiHandle: '' };

    it('someone else\'s withheld payout names no payee and never the settler', () => {
        const e = entry({
            entryType: 'payout', amount: -500, category: 'payout', status: 'confirmed',
            source: 'operation', sourceId: null, operationUuid: null, operationWithheld: true,
            counterpartyUserId: null, counterpartyText: null, transferGroupId: null,
            createdByUserId: 50, createdBy: settler,
        });
        const labels = ledgerRowLabels(e, { operationName });
        expect(labels).toEqual({ party: 'A restricted operation', source: null, withheld: true });
        expect(JSON.stringify(labels)).not.toContain('Rhee');
    });

    it('the payee\'s own withheld payout keeps their name, with the op restricted', () => {
        const e = entry({
            entryType: 'payout', amount: -500, category: 'payout',
            source: 'operation', sourceId: null, operationUuid: null, operationWithheld: true,
            counterpartyUserId: 3, counterparty: payee, createdBy: settler,
        });
        expect(ledgerRowLabels(e, { operationName })).toEqual({
            party: 'Ander Kraus', source: 'A restricted operation', withheld: true,
        });
    });

    it('A craft\'s materials claim names the crafter it pays, then Blueprints, and nothing of the craft', async () => {
        const { craftMaterialsSourceId, craftMaterialsOldSourceId } = await import('../lib/blueprintMaterials');
        const e = entry({
            entryType: 'payout', amount: -340_000, category: 'payout', status: 'pending',
            source: 'blueprint', sourceId: craftMaterialsSourceId(91, 3), counterpartyUserId: 3, counterparty: payee, createdBy: payee,
        });
        expect(ledgerRowLabels(e)).toEqual({ party: 'Ander Kraus', source: 'Blueprints', withheld: false });
        expect(describeLedgerSource(e)).toBe('Blueprints');
        // A second crafter's pair reads the same, naming that crafter; a line under the pair's old form still reads as it did.
        const second = { id: 9, name: 'Mira Sovik' } as typeof payee;
        const secondLine = { ...e, sourceId: craftMaterialsSourceId(91, 9), counterpartyUserId: 9, counterparty: second, createdBy: second };
        expect(craftMaterialsSourceId(91, 9)).not.toBe(e.sourceId);
        expect(ledgerRowLabels(secondLine)).toEqual({ party: 'Mira Sovik', source: 'Blueprints', withheld: false });
        const old = { ...e, sourceId: craftMaterialsOldSourceId(91) };
        expect(old.sourceId).toBe('craft:91:materials');
        expect(ledgerRowLabels(old)).toEqual({ party: 'Ander Kraus', source: 'Blueprints', withheld: false });
        expect(describeLedgerSource(old)).toBe('Blueprints');
    });

    it('a settlement\'s earnings and cost rows name the op, never the settler', () => {
        const earnings = entry({
            entryType: 'deposit', amount: 3_420_000, category: 'op_earnings', status: 'confirmed',
            source: 'operation', sourceId: OP, operationUuid: OP, createdBy: settler,
        });
        expect(ledgerRowLabels(earnings, { operationName })).toEqual({ party: 'Halo Sweep', source: null, withheld: false });
        const cost = entry({
            entryType: 'withdrawal', amount: -180_000, category: 'repairs', status: 'confirmed',
            source: 'operation', sourceId: OP, operationUuid: OP, createdBy: settler,
        });
        expect(ledgerRowLabels(cost).party).toBe('An earlier operation');
        const moduleRow = entry({ source: 'fleet', sourceId: 'ship:9', createdBy: settler });
        expect(ledgerRowLabels(moduleRow).party).toBe('Fleet');
    });

    it('a visible op\'s payout names the payee with the op under it', () => {
        const e = entry({
            entryType: 'payout', amount: -500, category: 'payout',
            source: 'operation', sourceId: OP, operationUuid: OP, counterpartyUserId: 3, counterparty: payee, createdBy: settler,
        });
        expect(ledgerRowLabels(e, { operationName })).toEqual({ party: 'Ander Kraus', source: 'Halo Sweep', withheld: false });
    });

    it('a hand-written entry still names whoever wrote it', () => {
        const e = entry({ createdBy: { id: 7, name: 'Vale', avatarUrl: '', rsiHandle: '' } });
        expect(ledgerRowLabels(e)).toEqual({ party: 'Vale', source: null, withheld: false });
        expect(ledgerRowLabels(entry()).party).toBe('Unknown');
    });
});

describe('ledgerCategoryWord', () => {
    it('shows each of the nine in the \'s words and Unsorted for none', () => {
        for (const c of LEDGER_CATEGORIES) {
            expect(ledgerCategoryWord({ category: c, entryType: 'deposit' })).toBe(LEDGER_CATEGORY_WORDS[c]);
        }
        expect(ledgerCategoryWord({ category: null, entryType: 'withdrawal' })).toBe(LEDGER_UNSORTED_WORD);
        expect(ledgerCategoryWord({ category: null, entryType: 'adjustment' })).toBe('UNSORTED');
    });

    it('a transfer leg carries no category word', () => {
        expect(ledgerCategoryWord({ category: null, entryType: 'transfer' })).toBeNull();
    });
});

describe('status words and reversibility', () => {
    it('the two receivable states read in words', () => {
        expect(LEDGER_STATUS_WORDS.receivable).toBe('Awaiting payment');
        expect(LEDGER_STATUS_WORDS.collected).toBe('Collected');
    });

    it('a confirmed transfer leg is not reversible; other confirmed entries are', () => {
        expect(ledgerEntryReversible(entry({ status: 'confirmed', entryType: 'transfer', transferGroupId: 'g' }))).toBe(false);
        expect(ledgerEntryReversible(entry({ status: 'confirmed', entryType: 'deposit' }))).toBe(true);
        expect(ledgerEntryReversible(entry({ status: 'confirmed', entryType: 'payout', source: 'operation', sourceId: OP, operationUuid: OP }))).toBe(true);
        expect(ledgerEntryReversible(entry({ status: 'pending', entryType: 'deposit' }))).toBe(false);
    });

    it('the correction of an op payout or a receivable\'s claim is final', () => {
        // The before-insert trigger copies the original's source onto its correction.
        const ofPayout = entry({
            status: 'confirmed', entryType: 'adjustment', amount: 500, category: 'correction',
            relatedEntryId: 'e-payout', source: 'operation', sourceId: OP, operationUuid: OP,
        });
        expect(ledgerEntryReversible(ofPayout)).toBe(false);
        const ofClaim = entry({
            status: 'confirmed', entryType: 'adjustment', amount: -800, category: 'correction',
            relatedEntryId: 'e-claim', source: 'request', sourceId: 'req:4',
        });
        expect(ledgerEntryReversible(ofClaim)).toBe(false);
        // A correction of a hand-written entry, and a hand adjustment, still reverse.
        expect(ledgerEntryReversible(entry({
            status: 'confirmed', entryType: 'adjustment', amount: -200, category: 'correction', relatedEntryId: 'e-hand',
        }))).toBe(true);
        expect(ledgerEntryReversible(entry({ status: 'confirmed', entryType: 'adjustment', amount: 50, category: 'correction' }))).toBe(true);
    });

    it('a row whose operation is withheld offers no Reverse', () => {
        const withheld = entry({
            status: 'confirmed', entryType: 'payout', amount: -500, category: 'payout',
            source: 'operation', sourceId: null, operationUuid: null, operationWithheld: true,
        });
        expect(ledgerEntryReversible(withheld)).toBe(false);
        expect(ledgerEntryReversible({ ...withheld, operationWithheld: false })).toBe(true);
    });
});

describe('deskVerbs: the desk speaks per entry type', () => {
    it('a payout: I\'ve paid it / Decline, and the dialog names the payee', () => {
        const v = deskVerbs(entry({
            entryType: 'payout', amount: -271818,
            counterparty: { id: 3, name: 'Ander Kraus', avatarUrl: '', rsiHandle: '' },
        }));
        expect(v.approve).toBe("I've paid it");
        expect(v.reject).toBe('Decline');
        expect(v.confirmTitle).toBe('Mark payout paid');
        expect(v.confirmText).toBe('I have paid this');
        expect(v.confirmMessage).toBe(`Confirm you have sent ${(271818).toLocaleString()} aUEC to Ander Kraus in game.`);
    });

    it('an allied guest\'s payout names the text counterparty', () => {
        const v = deskVerbs(entry({ entryType: 'payout', amount: -10, counterpartyText: 'Vex (allied guest)' }));
        expect(v.confirmMessage).toContain('to Vex (allied guest) in game.');
    });

    it('a withdrawal with no counterparty names nobody', () => {
        const v = deskVerbs(entry({
            entryType: 'withdrawal', amount: -95000,
            createdBy: { id: 7, name: 'Vale', avatarUrl: '', rsiHandle: '' },
        }));
        expect(v.approve).toBe("I've paid it");
        expect(v.confirmTitle).toBe('Mark withdrawal paid');
        expect(v.confirmMessage).toBe(`Confirm you have sent ${(95000).toLocaleString()} aUEC in game.`);
    });

    it('a deposit: Matched / Not there, with the reference', () => {
        const v = deskVerbs(entry({
            entryType: 'deposit', amount: 840000, memo: 'JR-8F2K-OP14',
            createdBy: { id: 7, name: 'Ander Kraus', avatarUrl: '', rsiHandle: '' },
        }));
        expect(v.approve).toBe('Matched');
        expect(v.reject).toBe('Not there');
        expect(v.confirmText).toBe('Matched');
        expect(v.confirmMessage).toBe(
            `Confirm ${(840000).toLocaleString()} aUEC from Ander Kraus has reached the org's in-game account. Reference JR-8F2K-OP14.`,
        );
    });

    it('a sourced deposit does not say its creator paid it in', () => {
        // A receivable's claim is written by whoever marked it paid; that person did not pay the org.
        const v = deskVerbs(entry({
            entryType: 'deposit', amount: 800, category: 'contract', source: 'request', sourceId: 'req:4',
            relatedEntryId: 'e-r', createdBy: { id: 9, name: 'Marker Vo', avatarUrl: '', rsiHandle: '' },
        }));
        expect(v.confirmMessage).toBe(`Confirm ${(800).toLocaleString()} aUEC has reached the org's in-game account.`);
    });
});

describe('buildDeskView: the desk reads the pending page, kept live by the ledger slice', () => {
    it('shows an old pending entry that the 200-row window no longer holds', () => {
        const old = entry({ createdAt: at(0), updatedAt: at(0) });
        // 250 newer confirmed rows: the old window (a filter of the newest 200) never saw `old`.
        const window200 = Array.from({ length: 200 }, (_, i) => entry({ status: 'confirmed', createdAt: at(1 + (i % 50)) }));
        const page: LedgerEntryPage = { entries: [old], total: 1 };
        const desk = buildDeskView(page, window200);
        expect(desk.entries.map((e) => e.id)).toEqual([old.id]);
        expect(desk.total).toBe(1);
        expect(desk.capped).toBe(false);
        expect(desk.fromPage).toBe(true);
        // The legacy source alone shows nothing.
        expect(buildDeskView(null, window200).entries).toEqual([]);
    });

    it('a capped page says so, with the exact total', () => {
        const rows = [entry(), entry(), entry()];
        const desk = buildDeskView({ entries: rows, total: 812 }, []);
        expect(desk.entries).toHaveLength(3);
        expect(desk.total).toBe(812);
        expect(desk.capped).toBe(true);
    });

    it('an entry approved elsewhere leaves the desk (the patched ledger row is newer)', () => {
        const a = entry({ updatedAt: at(1) });
        const b = entry({ updatedAt: at(1) });
        const approvedA = { ...a, status: 'confirmed' as const, updatedAt: at(2) };
        const desk = buildDeskView({ entries: [a, b], total: 2 }, [approvedA]);
        expect(desk.entries.map((e) => e.id)).toEqual([b.id]);
        expect(desk.total).toBe(1);
    });

    it('an equal timestamp still takes the live copy (a status flip need not bump updated_at)', () => {
        const a = entry({ updatedAt: at(1) });
        const desk = buildDeskView({ entries: [a], total: 1 }, [{ ...a, status: 'rejected' }]);
        expect(desk.entries).toEqual([]);
        expect(desk.total).toBe(0);
    });

    it('a stale ledger copy never overrides a newer page copy', () => {
        const a = entry({ updatedAt: at(5) });
        const desk = buildDeskView({ entries: [a], total: 1 }, [{ ...a, status: 'confirmed', updatedAt: at(1) }]);
        expect(desk.entries.map((e) => e.id)).toEqual([a.id]);
        expect(desk.total).toBe(1);
    });

    it('a pending entry submitted since the page loaded joins the desk and the count', () => {
        const a = entry({ createdAt: at(1) });
        const fresh = entry({ createdAt: at(9), entryType: 'payout', amount: -50 });
        const desk = buildDeskView({ entries: [a], total: 1 }, [fresh]);
        expect(desk.entries.map((e) => e.id)).toEqual([a.id, fresh.id]);
        expect(desk.total).toBe(2);
        expect(desk.capped).toBe(false);
    });

    it('while capped, a pending row outside the page is shown but not counted twice', () => {
        const rows = [entry({ createdAt: at(1) }), entry({ createdAt: at(2) })];
        const beyondCap = entry({ createdAt: at(30) });
        const desk = buildDeskView({ entries: rows, total: 5 }, [beyondCap]);
        expect(desk.entries.map((e) => e.id)).toEqual([...rows.map((r) => r.id), beyondCap.id]);
        expect(desk.total).toBe(5);
        expect(desk.capped).toBe(true);
    });

    it('lists oldest first', () => {
        const late = entry({ createdAt: at(40) });
        const early = entry({ createdAt: at(3) });
        const desk = buildDeskView({ entries: [late, early], total: 2 }, []);
        expect(desk.entries.map((e) => e.id)).toEqual([early.id, late.id]);
    });

    it('without a page it falls back to the pending rows of the ledger slice', () => {
        const p = entry();
        const desk = buildDeskView(null, [p, entry({ status: 'confirmed' })]);
        expect(desk.entries.map((e) => e.id)).toEqual([p.id]);
        expect(desk.fromPage).toBe(false);
    });
});

describe('requestsBadgeCount: the badge counts what the desk lists, payouts included', () => {
    const overview = (deposits: number, withdrawals: number): FinancesOverview => ({
        accounts: [], totalBalance: 0, thirtyDayNet: 0, recentEntries: [],
        pendingDepositsCount: deposits, pendingDepositsAmount: 0,
        pendingWithdrawalsCount: withdrawals, pendingWithdrawalsAmount: 0,
    });

    it('with the page, the desk\'s total (three pending payouts count)', () => {
        const payouts = [1, 2, 3].map(() => entry({ entryType: 'payout', amount: -10, category: 'payout', source: 'operation' }));
        const desk = buildDeskView({ entries: payouts, total: 3 }, []);
        // An overview that predates payouts in its outflow counts must not win.
        expect(requestsBadgeCount(desk, overview(0, 0))).toBe(3);
    });

    it('before the page arrives, the overview\'s pending figures', () => {
        const desk = buildDeskView(null, []);
        expect(requestsBadgeCount(desk, overview(2, 4))).toBe(6);
        expect(requestsBadgeCount(desk, null)).toBe(0);
    });
});
