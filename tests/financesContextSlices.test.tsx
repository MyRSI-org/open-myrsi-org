import React from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import type { LedgerEntry, LedgerEntryPage } from '../types';

// =============================================================================
// FinancesContext carries the desk's page and the receivables
// =============================================================================
// Both arrive only with the full 'finances' bundle. Any other response (an overview-only read
// or the ready list alone, finances_ready) must leave them as they are, and a malformed value reads
// as "not loaded" (null), never as "nothing pending".

type Setter = (data: Record<string, unknown>) => void;
const h = vi.hoisted(() => ({ setters: new Map<string, (data: Record<string, unknown>) => void>() }));

vi.mock('../contexts/DataCoreContext', () => ({
    useDataCore: () => ({
        registerSliceSetter: (key: string, setter: Setter) => {
            h.setters.set(key, setter);
            return () => { if (h.setters.get(key) === setter) h.setters.delete(key); };
        },
    }),
}));

const { FinancesProvider, useFinances, toLedgerEntryPage } = await import('../contexts/FinancesContext');

const row = (id: string): LedgerEntry => ({
    id, organizationId: 'org-1', accountId: 1, entryType: 'payout', amount: -10, status: 'pending', memo: null,
    counterpartyUserId: 3, counterpartyText: null, category: 'payout', source: 'operation', sourceId: 'op-1',
    operationUuid: null, relatedInventoryId: null, relatedEntryId: null, transferGroupId: 'g-1', createdByUserId: 5,
    approvedByUserId: null, approvedAt: null, notes: null, createdAt: '2026-09-20T12:00:00Z', updatedAt: '2026-09-20T12:00:00Z',
});

/** Pushes a response through every registered setter, the way DataCore's applyStateData does. */
const apply = (data: Record<string, unknown>) => act(() => { for (const s of h.setters.values()) s(data); });

function mount() {
    const seen: { pending: LedgerEntryPage | null; receivables: LedgerEntryPage | null } = { pending: null, receivables: null };
    const Probe = () => {
        const f = useFinances();
        seen.pending = f.treasuryPending;
        seen.receivables = f.treasuryReceivables;
        return null;
    };
    render(<FinancesProvider><Probe /></FinancesProvider>);
    return seen;
}

afterEach(() => { cleanup(); h.setters.clear(); });

describe('FinancesContext — treasuryPending / treasuryReceivables', () => {
    it('starts unloaded and takes both pages from the finances bundle', () => {
        const seen = mount();
        expect(seen.pending).toBeNull();
        expect(seen.receivables).toBeNull();
        apply({
            treasuryLedger: [],
            treasuryPending: { entries: [row('a'), row('b')], total: 640 },
            treasuryReceivables: { entries: [], total: 0 },
        });
        expect(seen.pending?.entries.map((e) => e.id)).toEqual(['a', 'b']);
        expect(seen.pending?.total).toBe(640);
        expect(seen.receivables).toEqual({ entries: [], total: 0 });
    });

    it('an overview-only refetch leaves the pages as they are', () => {
        const seen = mount();
        apply({ treasuryPending: { entries: [row('a')], total: 1 }, treasuryReceivables: { entries: [row('r')], total: 1 } });
        apply({ financesOverview: { accounts: [] } });
        expect(seen.pending?.entries.map((e) => e.id)).toEqual(['a']);
        expect(seen.receivables?.entries.map((e) => e.id)).toEqual(['r']);
    });

    it('a malformed page reads as not loaded', () => {
        const seen = mount();
        apply({ treasuryPending: { entries: [row('a')], total: 1 } });
        apply({ treasuryPending: { rows: [] } });
        expect(seen.pending).toBeNull();
    });
});

describe('toLedgerEntryPage', () => {
    it('keeps a well-formed page and never reports fewer rows than it carries', () => {
        expect(toLedgerEntryPage({ entries: [row('a')], total: 3 })).toEqual({ entries: [row('a')], total: 3 });
        expect(toLedgerEntryPage({ entries: [row('a'), row('b')], total: 1 })?.total).toBe(2);
    });

    it('anything else is null', () => {
        for (const bad of [null, undefined, 3, 'x', [], { entries: 'x', total: 1 }, { entries: [], total: '1' }, { entries: [], total: Number.NaN }]) {
            expect(toLedgerEntryPage(bad)).toBeNull();
        }
    });
});

describe('FinancesContext — the ready list alone (finances_ready, 16.0.6)', () => {
    it('a finances_ready response moves the ready list and nothing else', () => {
        const seen: Record<string, unknown> = {};
        const Probe = () => {
            const f = useFinances();
            React.useEffect(() => {
                Object.assign(seen, { ready: f.treasuryReadyOps, pending: f.treasuryPending, ledger: f.treasuryLedger, accounts: f.treasuryAccounts, overview: f.financesOverview });
            });
            return null;
        };
        render(<FinancesProvider><Probe /></FinancesProvider>);
        const overview = { accounts: [] };
        apply({ financesOverview: overview, treasuryAccounts: [], treasuryLedger: [row('a')], treasuryPending: { entries: [row('p')], total: 1 }, treasuryReadyOps: null });
        const before = { ...seen };
        const op = { id: 'op-1', name: 'Halo Sweep', settleReadyAt: '2026-09-13T00:00:00Z', tracksUec: true, totalUec: 1, totalCosts: 0 };
        apply({ treasuryReadyOps: { ops: [op], total: 1 } });
        expect(seen.ready).toEqual({ ops: [op], total: 1 });
        for (const k of ['pending', 'ledger', 'accounts', 'overview'] as const) expect(seen[k], k).toBe(before[k]);
    });
});
