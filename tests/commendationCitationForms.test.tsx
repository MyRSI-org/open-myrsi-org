import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';

// =============================================================================
// The award forms ask for a CITATION, the server's way
// =============================================================================
// The server now refuses a blank citation and one over 500 characters, in words, and never cuts one
// short (lib/commendations.ts, called by lib/db/system.ts). The forms said "Reason for Award" or
// "Reason (optional)", and the bulk form SENT null for a blank one — a batch the server now refuses
// whole. So every award form: a field named Citation, required, the help line the member reads it
// by, a counter to the SERVER's cap counted the server's way, Save only when the server would take
// it, over-length said and never cut, and the trimmed words sent (never null).

const h = vi.hoisted(() => ({
    awardCommendation: vi.fn(async () => undefined),
    rpc: vi.fn(async () => ({ data: { updated: 1, total: 1, skipped: 0 } })),
}));

vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        commendations: [{ id: 7, name: 'Rescue Star' }],
        members: [{ id: 10, name: 'Ann Vale', avatarUrl: '', rank: null }],
        awardCommendation: h.awardCommendation,
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 99 } }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ refreshMainState: vi.fn(async () => undefined) }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: h.rpc } }));

const AwardSingleCommendationModal = (await import('../components/modals/AwardSingleCommendationModal')).default;
const AwardCommendationModal = (await import('../components/modals/AwardCommendationModal')).default;
const BulkGrantCommendationModal = (await import('../components/modals/BulkGrantCommendationModal')).default;
const { COMMENDATION_CITATION_MAX, CITATION_HELP, CITATION_TOO_LONG, citationProblem } = await import('../lib/commendations');
const serverSide = await import('../lib/db/system');

const ann = { id: 10, name: 'Ann Vale' } as never;
const citation = () => screen.getByRole('textbox', { name: /citation/i }) as HTMLTextAreaElement;
const type = (text: string) => fireEvent.change(citation(), { target: { value: text } });
const count = () => screen.getByTestId('citation-count').textContent;

beforeEach(() => { h.awardCommendation.mockClear(); h.rpc.mockClear(); });
afterEach(cleanup);

describe('one rule on both sides', () => {
    it('the server gate is the same rule the forms ask (one module, one cap, one set of words)', () => {
        expect(serverSide.COMMENDATION_CITATION_MAX).toBe(COMMENDATION_CITATION_MAX);
        expect(serverSide.CITATION_TOO_LONG).toBe(CITATION_TOO_LONG);
        expect(() => serverSide.citationOf('x'.repeat(COMMENDATION_CITATION_MAX + 1))).toThrow(CITATION_TOO_LONG);
        expect(citationProblem('x'.repeat(COMMENDATION_CITATION_MAX + 1))).toBe(CITATION_TOO_LONG);
        // Counted in characters as the server counts them: 500 medals are 500, not 1,000 UTF-16 units.
        expect(citationProblem('🎖'.repeat(COMMENDATION_CITATION_MAX))).toBeNull();
    });
});

describe('awarding one member (the record rail\'s Award commendation)', () => {
    const open = () => render(<AwardSingleCommendationModal isOpen onClose={() => {}} user={ann} />);
    const award = () => screen.getByRole('button', { name: 'Award' });

    it('a Citation field, required, with the help line and a counter to the server cap', () => {
        open();
        expect(citation()).toBeRequired();
        expect(screen.getByText(CITATION_HELP)).toBeInTheDocument();
        expect(count()).toBe(`0 / ${COMMENDATION_CITATION_MAX}`);
        expect(screen.queryByText(/reason/i)).toBeNull();
    });

    it('Award waits for a commendation AND a citation; spaces are not a citation', () => {
        open();
        fireEvent.change(screen.getByLabelText(/select commendation/i), { target: { value: '7' } });
        expect(award()).toBeDisabled();
        type('   ');
        expect(award()).toBeDisabled();
        type('Brought four people home.');
        expect(award()).toBeEnabled();
    });

    it('over the cap: said in the server\'s words, the words kept whole, Award waits', () => {
        open();
        fireEvent.change(screen.getByLabelText(/select commendation/i), { target: { value: '7' } });
        type('x'.repeat(COMMENDATION_CITATION_MAX + 1));
        expect(screen.getByRole('alert')).toHaveTextContent(CITATION_TOO_LONG);
        expect(count()).toBe(`${COMMENDATION_CITATION_MAX + 1} / ${COMMENDATION_CITATION_MAX}`);
        expect(citation().value).toHaveLength(COMMENDATION_CITATION_MAX + 1);
        expect(award()).toBeDisabled();
    });

    it('sends the trimmed citation', async () => {
        open();
        fireEvent.change(screen.getByLabelText(/select commendation/i), { target: { value: '7' } });
        type('  Brought four people home.  ');
        await act(async () => { fireEvent.click(award()); });
        expect(h.awardCommendation).toHaveBeenCalledWith(10, 7, 'Brought four people home.');
    });
});

describe('awarding one commendation to several members', () => {
    it('the same field, and Award Selected waits for a citation', async () => {
        render(<AwardCommendationModal isOpen onClose={() => {}} commendation={{ id: 7, name: 'Rescue Star' } as never} />);
        expect(screen.getByText(CITATION_HELP)).toBeInTheDocument();
        fireEvent.click(screen.getByText('Ann Vale'));
        const go = screen.getByRole('button', { name: 'Award selected' });
        expect(go).toBeDisabled();
        type('For the Yela evacuation.');
        expect(go).toBeEnabled();
        await act(async () => { fireEvent.click(go); });
        expect(h.awardCommendation).toHaveBeenCalledWith(10, 7, 'For the Yela evacuation.');
    });
});

describe('the bulk grant (Admin › Members)', () => {
    const open = () => render(<BulkGrantCommendationModal selectedUsers={[ann]} onClose={() => {}} />);
    const grant = () => screen.getByRole('button', { name: 'Grant' });

    it('the citation is required: no "optional", Grant waits for one', () => {
        open();
        expect(screen.queryByText(/optional/i)).toBeNull();
        fireEvent.change(screen.getByRole('combobox'), { target: { value: '7' } });
        expect(grant()).toBeDisabled();
        type('For the Yela evacuation.');
        expect(grant()).toBeEnabled();
        type('x'.repeat(COMMENDATION_CITATION_MAX + 1));
        expect(grant()).toBeDisabled();
    });

    it('sends the trimmed citation, never null', async () => {
        open();
        fireEvent.change(screen.getByRole('combobox'), { target: { value: '7' } });
        type('  For the Yela evacuation.  ');
        await act(async () => { fireEvent.click(grant()); });
        expect(h.rpc).toHaveBeenCalledWith('admin:bulk_grant_commendation', { targetUserIds: [10], commendationId: 7, reason: 'For the Yela evacuation.' });
    });

    it('nobody else in the selection is told anything; the presser in it is left out, told, and not sent: the server would refuse the whole call', async () => {
        open();
        expect(screen.queryByTestId('bulk-grant-self-left-out')).toBeNull();
        cleanup();
        render(<BulkGrantCommendationModal selectedUsers={[ann, { id: 99, name: 'The Presser' }] as never} onClose={() => {}} />);
        expect(screen.getByTestId('bulk-grant-self-left-out')).toHaveTextContent('You are left out of this grant');
        expect(screen.getByText('1 member selected')).toBeInTheDocument();
        fireEvent.change(screen.getByRole('combobox'), { target: { value: '7' } });
        type('For the Yela evacuation.');
        await act(async () => { fireEvent.click(grant()); });
        expect(h.rpc).toHaveBeenCalledWith('admin:bulk_grant_commendation', { targetUserIds: [10], commendationId: 7, reason: 'For the Yela evacuation.' });
    });

    it('with nobody else selected there is nothing to grant', () => {
        render(<BulkGrantCommendationModal selectedUsers={[{ id: 99, name: 'The Presser' }] as never} onClose={() => {}} />);
        fireEvent.change(screen.getByRole('combobox'), { target: { value: '7' } });
        type('For the Yela evacuation.');
        expect(grant()).toBeDisabled();
    });
});
