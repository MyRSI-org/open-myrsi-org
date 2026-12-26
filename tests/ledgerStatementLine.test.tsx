import React from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import type { LedgerEntry, TreasuryAccount } from '../types';
import { composeStatementNote, isStatementNote } from '../lib/treasuryStatements';
import { ledgerEntryReversible } from '../lib/ledgerSourceLine';

// =============================================================================
// A statement's correction on the ledger register; its signed line ("Stated by <MemberChip> · 15 Sep"), and no Reverse
// (041 refuses it for ever; the next statement corrects it, so no control is offered for it to refuse).
// =============================================================================

const fmt = vi.hoisted(() => Object.assign((s: string) => s, { date: (s: string) => s, time: (s: string) => s, prefs: {} }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewMemberProfile: vi.fn() }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1 }, hasPermission: () => false }),
    useFormatDate: () => fmt,
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [] }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: {} }) }));

const LedgerRegister = (await import('../components/views/finances/ledger/LedgerRegister')).default;

const officer = { id: 3, name: 'Cdr Vale', avatarUrl: '', rsiHandle: 'CdrVale' };
const entry = (o: Partial<LedgerEntry> = {}): LedgerEntry => ({
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001', organizationId: 'org-1', accountId: 1, entryType: 'adjustment', amount: -55_000, status: 'confirmed',
    memo: null, counterpartyUserId: null, counterpartyText: null, category: 'correction', source: null, sourceId: null, operationUuid: null, relatedInventoryId: null,
    relatedEntryId: null, transferGroupId: null, createdByUserId: 3, createdBy: officer, approvedByUserId: 3, approvedBy: officer, approvedAt: '2026-09-15T10:00:00Z',
    notes: composeStatementNote('unrecorded_spend', 'Fuel for the Halo run'), createdAt: '2026-09-15T10:00:00Z', updatedAt: '2026-09-15T10:00:00Z', ...o,
});
const account = { id: 1, name: 'General' } as unknown as TreasuryAccount;
const ctx = {
    accounts: new Map([[1, account]]), format: (s: string) => `T(${s})`, day: (s: string) => `d(${s})`, time: (s: string) => `t(${s})`,
    canReverse: true, onReverse: vi.fn(), onOpenEntry: vi.fn(), showBalance: false,
};
const open = (e: LedgerEntry) => render(<LedgerRegister items={[{ kind: 'entry', entry: e }]} ctx={ctx} openKey={e.id} onToggle={vi.fn()} />);

afterEach(cleanup);

describe('the register', () => {
    it("a statement's correction opens on its signed line: who stated it as their chip, and the day", () => {
        open(entry());
        const line = document.querySelector('[data-signed-line]') as HTMLElement;
        expect(line).toHaveTextContent('Stated by');
        expect(line).toHaveTextContent('Cdr Vale');
        expect(line).toHaveTextContent('d(2026-09-15T10:00:00Z)');
        expect(line.querySelector('[data-member-chip="inline"]')).not.toBeNull();
    });

    it('a member the row no longer names: "an officer", never a blank', () => {
        open(entry({ createdBy: undefined }));
        expect(document.querySelector('[data-signed-line]')).toHaveTextContent('Stated by an officer');
    });

    it('its Reverse is not offered; a plain adjustment and a deposit keep theirs', () => {
        open(entry());
        expect(screen.queryByRole('button', { name: /^Reverse:/ })).toBeNull();
        cleanup();
        open(entry({ notes: 'Counted twice after a retry' }));
        expect(screen.getByRole('button', { name: /^Reverse:/ })).toBeInTheDocument();
        cleanup();
        open(entry({ entryType: 'deposit', amount: 500, notes: composeStatementNote('unknown', null) }));
        expect(screen.getByRole('button', { name: /^Reverse:/ })).toBeInTheDocument();
    });
});

describe('a request its member took back', () => {
    const asked = (o: Partial<LedgerEntry> = {}) => entry({ entryType: 'withdrawal', amount: -900, status: 'rejected', category: null, notes: 'Fuel', counterpartyUserId: 3, ...o });
    it('reads withdrawn by the member, names no officer and never says declined', () => {
        open(asked({ withdrawnByMember: true, approvedByUserId: null, approvedBy: undefined }));
        expect(screen.getByTestId('ledger-who-when')).toHaveTextContent('WithdrawnBy the member · T(2026-09-15T10:00:00Z)');
        expect(document.body).not.toHaveTextContent(/declined|rejected|an officer/i);
    });
    it('one an officer turned down still names them', () => {
        open(asked());
        expect(screen.getByTestId('ledger-who-when')).toHaveTextContent('DeclinedCdr Vale');
    });
});

describe('what marks a correction as a statement\'s', () => {
    it('exactly a line composeStatementNote writes, for each of the four reasons, with or without words', () => {
        for (const r of ['unrecorded_spend', 'deposit_never_arrived', 'game_reset', 'unknown'] as const) {
            expect(isStatementNote(composeStatementNote(r, null))).toBe(true);
            expect(isStatementNote(composeStatementNote(r, 'words'))).toBe(true);
        }
    });

    it('a look-alike is not one, so a plain adjustment keeps its Reverse', () => {
        for (const n of [null, '', 'Treasury statement', 'Treasury statement · we looked', 'Treasury statement · We don\'t knowing', 'See Treasury statement · We don\'t know']) {
            expect(isStatementNote(n)).toBe(false);
        }
        expect(ledgerEntryReversible(entry({ notes: 'Treasury statement · we looked' }))).toBe(true);
    });
});
