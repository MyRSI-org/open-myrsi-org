import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor, within } from '@testing-library/react';

// =============================================================================
// A unit lead's transfer row on Needs you opens its case, beside Approve and Decline (since 12-11 every such row: the lead view answers its lead). The
// server marks the row (`opensCase`, tests/needsYouTransferOpen.test.ts); the landing keeps the mark only as exactly true and only beside the transfer's
// facts; the model turns it into the case to open; the page draws Open only for a marked row, hides it (never greys it) where the app cannot open that
// case here, and a press opens that case. In the shell the press is the case file's address.
// =============================================================================

const h = vi.hoisted(() => ({
    needs: null as unknown,
    open: null as unknown as ReturnType<typeof vi.fn<(...a: unknown[]) => void>>,
    fmt: Object.assign((s: string) => s, { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 30, name: 'Lead Thirty', role: 'Member', roleId: 2 }, hasPermission: (p: string) => p === 'hr:view' }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: { hr: { enabled: true } }, clientRoleId: 1 }, isFetching: {}, refreshHR: async () => undefined }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrApplicants: [], hrJobs: [], hrInterviews: [], hrTransfers: [] }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [] }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openAddProspectModal: vi.fn(), openCreateJobModal: vi.fn() }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({
        peopleOpsPage: 'needs-you', peopleOpsTab: null, peopleOpsAct: null,
        openPeopleOps: h.open, replacePeopleOps: vi.fn(), clearPeopleOpsAct: vi.fn(), openConsole: vi.fn(),
        setSelectedCaseFile: vi.fn(), setActiveView: vi.fn(),
    }),
}));
vi.mock('../components/views/peopleOps/peopleOpsClient', async (orig) => ({
    ...(await orig<typeof import('../components/views/peopleOps/peopleOpsClient')>()),
    readNeedsYou: async () => h.needs,
    readOfficerCount: async () => 3,
    peopleOpsAct: vi.fn(async () => ({})),
}));

import NeedsYouPage, { type NeedsYouPageProps } from '../components/views/peopleOps/needsYou/NeedsYouPage';
import PeopleOpsView from '../components/views/peopleOps/shell/PeopleOpsView';
import { landNeedsYou, type NeedsYouRead } from '../components/views/peopleOps/peopleOpsClient';
import { needsYouModel } from '../components/views/peopleOps/needsYou/needsYouModel';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-10T12:00:00Z');
const CASE = '00000000-0000-4000-8000-000000000501';
const OTHER_CASE = '00000000-0000-4000-8000-000000000502';
const band = (rows: unknown[]) => ({ rows, meta: null, more: false });
const facts = (o: Record<string, unknown> = {}) => ({
    stage: 'gaining', member: { userId: 20, name: 'Ria Vance', handle: 'riav' }, fromUnit: 'Squad', toUnit: 'Gamma',
    why: null, dueAt: new Date(NOW + 4 * DAY).toISOString(), ...o,
});
const stageRow = (o: Record<string, unknown> = {}) => ({
    id: 1, type: 'hr_transfer_stage', source: 'hr_transfer_stage', sourceId: CASE, title: 'A transfer needs your answer',
    link: '?view=people-ops&page=needs-you', createdAt: new Date(NOW - 2 * DAY).toISOString(), transfer: facts(), ...o,
});
const readOf = (...owed: unknown[]): NeedsYouRead => landNeedsYou({ peopleNeedsYou: { owed: band(owed), interviews: band([]), owned: null, unclaimed: null, month: null } });
const props = (read: NeedsYouRead, o: Partial<NeedsYouPageProps> = {}): NeedsYouPageProps => ({
    status: 'ready', read, now: NOW, canClaim: false, officers: 3, onOpenLink: vi.fn(), onOpenCase: vi.fn(), onOpenInterviews: vi.fn(),
    onClaim: vi.fn(async () => undefined), onRetry: vi.fn(), answerTransfer: vi.fn(async () => undefined), ...o,
});
afterEach(cleanup);
beforeEach(() => {
    h.open = vi.fn((..._a: unknown[]) => undefined);
    h.needs = null;
});

describe('the mark lands as sent, and only as sent', () => {
    it('kept on a transfer row the server marked; exactly true, or nothing', () => {
        expect(readOf(stageRow({ opensCase: true })).owed.rows[0]).toMatchObject({ opensCase: true });
        for (const stray of ['true', 1, {}, false, null]) {
            expect(readOf(stageRow({ opensCase: stray })).owed.rows[0], String(stray)).not.toHaveProperty('opensCase');
        }
        expect(readOf(stageRow()).owed.rows[0]).not.toHaveProperty('opensCase');
    });

    it('never on a row without the transfer\'s facts (a stage the viewer does not answer, any other owed row)', () => {
        const [noFacts, sponsor] = readOf(
            stageRow({ transfer: undefined, opensCase: true }),
            { id: 2, type: 'hr_sponsor', source: 'hr_sponsor', sourceId: OTHER_CASE, title: 'Sponsor', link: null, createdAt: new Date(NOW).toISOString(), opensCase: true },
        ).owed.rows;
        expect(noFacts).not.toHaveProperty('opensCase');
        expect(sponsor).not.toHaveProperty('opensCase');
    });

    it('the model opens the row\'s own case only where it is marked', () => {
        const m = needsYouModel(readOf(stageRow({ opensCase: true }), stageRow({ id: 3, sourceId: OTHER_CASE })), NOW, false);
        const byCase = new Map(m.yours.map((i) => [i.transfer?.caseId, i.transfer?.open]));
        expect(byCase.get(CASE)).toBe(CASE);
        expect(byCase.get(OTHER_CASE)).toBeNull();
    });
});

describe('the page: Open beside the answer, only where it opens', () => {
    it('a marked row draws Open beside Endorse transfer and Decline; a press opens that case, and answers nothing', () => {
        const onOpenCase = vi.fn();
        const answerTransfer = vi.fn(async () => undefined);
        render(<NeedsYouPage {...props(readOf(stageRow({ opensCase: true })), { onOpenCase, answerTransfer })} />);
        const row = document.querySelector('[data-transfer-answer]') as HTMLElement;
        expect(within(row).getByRole('button', { name: 'Endorse the transfer: Ria Vance' })).toBeInTheDocument();
        const open = within(row).getByRole('button', { name: 'Open the case: Ria Vance' });
        expect(open).toHaveTextContent('Open');
        expect(open).not.toBeDisabled();
        fireEvent.click(open);
        expect(onOpenCase).toHaveBeenCalledTimes(1);
        expect(onOpenCase).toHaveBeenCalledWith(CASE);
        expect(answerTransfer).not.toHaveBeenCalled();
        expect(row.textContent).not.toContain('—');
    });

    it('an unmarked row draws no Open at all (the answer stays)', () => {
        render(<NeedsYouPage {...props(readOf(stageRow()))} />);
        const row = document.querySelector('[data-transfer-answer]') as HTMLElement;
        expect(row.querySelector('[data-transfer-act="endorse"]')).not.toBeNull();
        expect(row.querySelector('[data-transfer-act="open"]')).toBeNull();
        expect(within(row).queryByRole('button', { name: /^Open/ })).toBeNull();
    });

    it('where the app cannot open that case here, Open is hidden, never greyed; the other row keeps its own', () => {
        const canOpenCase = vi.fn((id: string) => id !== CASE);
        render(<NeedsYouPage {...props(readOf(stageRow({ opensCase: true }), stageRow({ id: 3, sourceId: OTHER_CASE, opensCase: true, transfer: facts({ member: { userId: 21, name: 'Tam Holt', handle: null } }) })), { canOpenCase })} />);
        const rows = [...document.querySelectorAll('[data-transfer-answer]')] as HTMLElement[];
        const ria = rows.find((r) => r.textContent?.includes('Ria Vance')) as HTMLElement;
        const tam = rows.find((r) => r.textContent?.includes('Tam Holt')) as HTMLElement;
        expect(ria.querySelector('[data-transfer-act="open"]')).toBeNull();
        expect(ria.querySelector('[data-transfer-act="endorse"]')).not.toBeNull();
        expect(within(tam).getByRole('button', { name: 'Open the case: Tam Holt' })).not.toBeDisabled();
        expect(canOpenCase).toHaveBeenCalledWith(CASE);
        expect(canOpenCase).toHaveBeenCalledWith(OTHER_CASE);
    });

    it('while the decline is being written, Open steps aside; Cancel brings it back', () => {
        render(<NeedsYouPage {...props(readOf(stageRow({ opensCase: true })))} />);
        const row = document.querySelector('[data-transfer-answer]') as HTMLElement;
        fireEvent.click(within(row).getByRole('button', { name: 'Decline: Ria Vance' }));
        expect(row.querySelector('[data-transfer-act="open"]')).toBeNull();
        fireEvent.click(within(row).getByRole('button', { name: 'Cancel' }));
        expect(row.querySelector('[data-transfer-act="open"]')).not.toBeNull();
    });
});

describe('in the shell', () => {
    it('a lead\'s Open goes to the case file\'s address for that case', async () => {
        h.needs = readOf(stageRow({ opensCase: true }));
        render(<PeopleOpsView />);
        const open = await waitFor(() => {
            const el = document.querySelector('[data-transfer-act="open"]');
            expect(el).not.toBeNull();
            return el as HTMLElement;
        });
        fireEvent.click(open);
        expect(h.open).toHaveBeenCalledWith(null, { caseId: CASE });
    });

    it('an unmarked row in the shell offers no Open', async () => {
        h.needs = readOf(stageRow());
        render(<PeopleOpsView />);
        await waitFor(() => expect(document.querySelector('[data-transfer-answer]')).not.toBeNull());
        expect(document.querySelector('[data-transfer-act="open"]')).toBeNull();
    });
});
