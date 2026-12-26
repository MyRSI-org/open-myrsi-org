import { describe, it, expect } from 'vitest';
import {
    stagePlan, moneyLineFor, stageMoneySourceId, contractRef, backedKind, listingSource, reportQueueFor, isReportDecision,
    MARKETPLACE_WORDS, ONE_STAGE_TITLE, STAGES_MAX, STAGE_TITLE_MAX, STAGE_AMOUNT_MAX_UEC, FINANCES_OFF_WORDS, BACKED_KINDS,
    type MoneyTrade,
} from '../lib/marketplace';
import { isLedgerSourceId, isLedgerSource, isLedgerCategory, ledgerCategoryDirection, LEDGER_MEMO_MAX } from '../lib/ledger';
import { looksMinted, DEPOSIT_REFERENCE_RE } from '../lib/depositReference';

// =============================================================================
// The Marketplace's pure rules (lib/marketplace.ts): how a trade splits into stages, the money table, what backs a
// listing, the contract's reference, which desk a report goes to, the refusals in words. Each block fails when its rule
// is undone.
// =============================================================================

describe('stagePlan: the stages add up, and none given is one stage', () => {
    it('no stages given: one stage for the whole trade, its quantity and its total', () => {
        for (const none of [undefined, null, []]) {
            expect(stagePlan({ quantity: 300, totalUec: 1_500_000 }, none)).toEqual({
                ok: true, stages: [{ title: ONE_STAGE_TITLE, sortOrder: 0, quantity: 300, amountUec: 1_500_000 }],
            });
        }
    });

    it('a trade with no quantity and no price is one stage of 0 aUEC, still a stage', () => {
        expect(stagePlan({ quantity: null, totalUec: null })).toEqual({
            ok: true, stages: [{ title: ONE_STAGE_TITLE, sortOrder: 0, quantity: null, amountUec: 0 }],
        });
        const three = stagePlan({ quantity: null, totalUec: null }, [{}, {}, {}]);
        expect(three.ok && three.stages.map((s) => s.amountUec)).toEqual([0, 0, 0]);
    });

    it('given stages that add up are frozen in order, a blank title numbered', () => {
        const plan = stagePlan({ quantity: 300, totalUec: 900 }, [
            { title: '  First load ', quantity: 100, amountUec: 300 },
            { title: '', quantity: 100, amountUec: 300 },
            { quantity: 100, amountUec: 300 },
        ]);
        expect(plan).toEqual({ ok: true, stages: [
            { title: 'First load', sortOrder: 0, quantity: 100, amountUec: 300 },
            { title: 'Stage 2', sortOrder: 1, quantity: 100, amountUec: 300 },
            { title: 'Stage 3', sortOrder: 2, quantity: 100, amountUec: 300 },
        ] });
        const long = stagePlan({ quantity: 1, totalUec: null }, [{ title: 'x'.repeat(400), quantity: 1 }]);
        expect(long.ok && long.stages[0].title).toHaveLength(STAGE_TITLE_MAX);
    });

    it('a stage may carry only money, or only goods, while the sums hold', () => {
        expect(stagePlan({ quantity: 1, totalUec: 300 }, [{ quantity: 1, amountUec: 100 }, { amountUec: 200 }]).ok).toBe(true);
        expect(stagePlan({ quantity: 2, totalUec: 300 }, [{ quantity: 1, amountUec: 0 }, { quantity: 1, amountUec: 300 }]).ok).toBe(true);
    });

    it.each([
        ['the quantities fall short', { quantity: 300, totalUec: 900 }, [{ quantity: 100, amountUec: 450 }, { quantity: 199, amountUec: 450 }]],
        ['the amounts run over', { quantity: 2, totalUec: 900 }, [{ quantity: 1, amountUec: 450 }, { quantity: 1, amountUec: 451 }]],
        ['a stage splits a quantity the trade does not have', { quantity: null, totalUec: 900 }, [{ quantity: 1, amountUec: 900 }]],
        ['a stage splits a price the trade does not have', { quantity: 2, totalUec: null }, [{ quantity: 2, amountUec: 0 }]],
        ['a stage carries nothing', { quantity: 2, totalUec: 900 }, [{ quantity: 2, amountUec: 900 }, { amountUec: 0 }]],
        ['a part of a unit', { quantity: 2, totalUec: 900 }, [{ quantity: 1.5, amountUec: 450 }, { quantity: 0.5, amountUec: 450 }]],
        ['a negative amount', { quantity: 2, totalUec: 900 }, [{ quantity: 1, amountUec: 1000 }, { quantity: 1, amountUec: -100 }]],
        ['the total is past the ledger ceiling', { quantity: 1, totalUec: STAGE_AMOUNT_MAX_UEC + 1 }, [{ quantity: 1, amountUec: STAGE_AMOUNT_MAX_UEC + 1 }]],
    ] as Array<[string, { quantity: number | null; totalUec: number | null }, Array<{ quantity?: number; amountUec?: number }>]>)(
        'refused when %s', (_why, trade, stages) => {
            expect(stagePlan(trade, stages)).toEqual({ ok: false, code: 'STAGES_DONT_ADD_UP' });
        });

    it(`at most ${STAGES_MAX} stages`, () => {
        const each = (n: number) => Array.from({ length: n }, () => ({ quantity: 1, amountUec: 1 }));
        expect(stagePlan({ quantity: STAGES_MAX, totalUec: STAGES_MAX }, each(STAGES_MAX)).ok).toBe(true);
        expect(stagePlan({ quantity: STAGES_MAX + 1, totalUec: STAGES_MAX + 1 }, each(STAGES_MAX + 1)))
            .toEqual({ ok: false, code: 'TOO_MANY_STAGES' });
        expect(MARKETPLACE_WORDS.TOO_MANY_STAGES.words).toContain(String(STAGES_MAX));
    });
});

describe('moneyLineFor: the money table, one reading', () => {
    const on = { seller: true, buyer: true };
    const t = (seller: MoneyTrade['seller'], buyer: MoneyTrade['buyer'], oneOrg: boolean, goods = true): MoneyTrade => ({ seller, buyer, oneOrg, goods });
    const at = (trade: MoneyTrade, moment: 'delivered' | 'received', amountUec: number | null = 500, financesOn = on) =>
        moneyLineFor(trade, moment, { amountUec, financesOn });

    it('member to member writes nothing, ever', () => {
        for (const oneOrg of [true, false]) for (const m of ['delivered', 'received'] as const) {
            expect(at(t('member', 'member', oneOrg), m)).toEqual({ line: null, why: 'member_to_member' });
        }
    });

    it('the org sells: a receivable on its own ledger at each delivery, cargo sale for goods, contract for a service', () => {
        expect(at(t('org', 'member', true), 'delivered')).toEqual({ line: { ledger: 'seller', entry: 'receivable', category: 'cargo_sale', counterparty: 'member' } });
        expect(at(t('org', 'member', false, false), 'delivered')).toEqual({ line: { ledger: 'seller', entry: 'receivable', category: 'contract', counterparty: 'label' } });
        expect(at(t('org', 'member', true), 'received')).toEqual({ line: null, why: 'not_at_this_moment' });
    });

    it('the org buys from its own member: a pending withdrawal at the delivery, nothing at Received', () => {
        expect(at(t('member', 'org', true), 'delivered')).toEqual({ line: { ledger: 'buyer', entry: 'pending_withdrawal', category: 'kit_supply', counterparty: 'member' } });
        expect(at(t('member', 'org', true), 'received')).toEqual({ line: null, why: 'not_at_this_moment' });
    });

    it('the org buys across orgs: nothing at their delivery, a pending withdrawal on our ledger at our Received', () => {
        expect(at(t('member', 'org', false), 'delivered')).toEqual({ line: null, why: 'not_at_this_moment' });
        expect(at(t('member', 'org', false), 'received')).toEqual({ line: { ledger: 'buyer', entry: 'pending_withdrawal', category: 'kit_supply', counterparty: 'label' } });
    });

    it('org to org: each org writes only on its own books, at its own moment', () => {
        expect(at(t('org', 'org', false), 'delivered')).toMatchObject({ line: { ledger: 'seller', entry: 'receivable' } });
        expect(at(t('org', 'org', false), 'received')).toMatchObject({ line: { ledger: 'buyer', entry: 'pending_withdrawal' } });
    });

    it('Finances off on the ledger\'s org writes nothing and says so; the other org\'s switch does not matter', () => {
        expect(at(t('org', 'member', false), 'delivered', 500, { seller: false, buyer: true })).toEqual({ line: null, why: 'finances_off', words: FINANCES_OFF_WORDS });
        expect(at(t('org', 'member', false), 'delivered', 500, { seller: true, buyer: false }).line).not.toBeNull();
        expect(at(t('member', 'org', false), 'received', 500, { seller: true, buyer: false })).toMatchObject({ why: 'finances_off' });
    });

    it('a stage with no aUEC writes no line', () => {
        for (const amount of [0, null]) expect(at(t('org', 'member', true), 'delivered', amount)).toEqual({ line: null, why: 'nothing_to_pay' });
    });

    it('an org never trades with itself', () => {
        expect(() => at(t('org', 'org', true), 'delivered')).toThrow();
    });

    it('every line\'s category is a ledger category of its direction', () => {
        const lines = [t('org', 'member', true), t('org', 'member', false, false), t('member', 'org', true)]
            .map((trade) => at(trade, 'delivered').line!)
            .concat(at(t('member', 'org', false), 'received').line!);
        for (const l of lines) {
            expect(isLedgerCategory(l.category)).toBe(true);
            expect(ledgerCategoryDirection(l.category)).toBe(l.entry === 'receivable' ? 'in' : 'out');
        }
    });
});

describe('the source pair and the reference', () => {
    const id = '3F2504E0-4F89-41D3-9A0C-0305E82C3301';

    it('one source id per stage and per unwinding leg, in the spine\'s shape', () => {
        expect(isLedgerSource('marketplace')).toBe(true);
        expect(stageMoneySourceId(id, 42)).toBe('contract:3f2504e0-4f89-41d3-9a0c-0305e82c3301:stage:42');
        expect(stageMoneySourceId(id, 42, 'refund')).toBe('contract:3f2504e0-4f89-41d3-9a0c-0305e82c3301:stage:42:refund');
        for (const leg of [undefined, 'refund', 'refund_due'] as const) expect(isLedgerSourceId(stageMoneySourceId(id, 9_000_000_000, leg))).toBe(true);
        expect(() => stageMoneySourceId('not-a-uuid', 1)).toThrow();
        expect(() => stageMoneySourceId(id, 0)).toThrow();
    });

    it('the reference is made from the contract id, fits a memo and never looks like a minted deposit reference', () => {
        expect(contractRef(id)).toBe('MKT-3F2504E0');
        expect(contractRef(id.toLowerCase())).toBe(contractRef(id));
        expect(contractRef(id).length).toBeLessThanOrEqual(LEDGER_MEMO_MAX);
        expect(DEPOSIT_REFERENCE_RE.test(contractRef(id))).toBe(false);
        for (const slug of ['mkt', 'mkt3', 'MKT3F2', 'aurora']) expect(looksMinted(contractRef(id), slug), slug).toBe(false);
        expect(() => contractRef('MKT-123')).toThrow();
    });
});

describe('what backs a listing', () => {
    it('stock, an armoury line or a build; else a service, or goods on the seller\'s word', () => {
        expect(backedKind({ kind: 'item', warehouseStockId: 4 })).toBe('stock');
        expect(backedKind({ kind: 'item', qmInventoryId: 4 })).toBe('armoury');
        expect(backedKind({ kind: 'item', blueprintId: 4 })).toBe('build');
        expect(backedKind({ kind: 'service' })).toBe('service');
        expect(backedKind({ kind: 'item', warehouseStockId: null, qmInventoryId: null })).toBe('word');
        expect([...BACKED_KINDS]).toEqual(['stock', 'armoury', 'build', 'service', 'word']);
    });

    it('a listing names at most one source', () => {
        expect(listingSource({})).toBeNull();
        expect(() => listingSource({ warehouseStockId: 1, blueprintId: 2 })).toThrow();
    });
});

describe('which desk a report goes to', () => {
    it('the org\'s, whoever reports it', () => {
        expect(reportQueueFor({ reporterOrgId: 'a', listingOrgId: 'a' })).toBe('org');
        expect(reportQueueFor({ reporterOrgId: 'b', listingOrgId: 'a' })).toBe('org');
        expect(reportQueueFor({ reporterOrgId: null, listingOrgId: null })).toBe('org');
    });


    it('a desk decides one of three things', () => {
        expect(['leave_up', 'take_down', 'fix'].every(isReportDecision)).toBe(true);
        expect(isReportDecision('delete')).toBe(false);
    });
});

describe('the refusals in words', () => {
    it('each carries a status the dispatcher sends and a sentence, never an em dash', () => {
        for (const [code, w] of Object.entries(MARKETPLACE_WORDS)) {
            expect([400, 403, 404, 409], code).toContain(w.status);
            expect(w.words, code).toMatch(/^[A-Z].*\.$/);
            expect(w.words, code).not.toContain('—');
        }
        expect(MARKETPLACE_WORDS.RECORD_GONE.status).toBe(404);
        expect(MARKETPLACE_WORDS.NOT_FOR_ORG.status).toBe(403);
    });
});
