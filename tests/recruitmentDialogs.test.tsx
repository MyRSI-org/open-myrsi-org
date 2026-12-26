import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, cleanup, waitFor, fireEvent, screen } from '@testing-library/react';
import { AcceptDialog, DeclineDialog } from '../components/views/peopleOps/recruitment/RecruitmentDialogs';
import { capacityWords, cooldownWords, liftedBanWords } from '../components/views/peopleOps/recruitment/recruitmentModel';

// The discard question (useDiscardQuestion) asks through useNotification's confirm.
vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));

// =============================================================================
// The Decline and Accept dialogs: each says what follows BEFORE the click. Decline: a reason (staff only), the line they
// read, and the date they may apply again from the org's cooldown. Accept: the seat it takes (from the org's count and
// limit) and, for a member moving, the position they leave and that the backfill is asked, never published; after the
// accept, the backfill question. A refusal is the server's words. And the card's lifted-ban line: the ban's own reason only
// for an admin:user:ban holder.
// =============================================================================

const NOW = Date.parse('2026-10-18T12:00:00Z');
const CASE = '00000000-0000-4000-8000-000000000101';
const STAGE = '00000000-0000-4000-8000-000000000004';
const act = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({}));
// What the dispatcher sends back: its envelope round the handler's answer (api/services.ts), as peopleOpsAct hands it on.
const reply = (data: unknown) => ({ success: true, data });

beforeEach(() => { cleanup(); act.mockReset(); act.mockImplementation(async () => reply({})); });

describe('Decline: the reason, the line they read, the date they may apply again', () => {
    it('says the cooldown date before the click and sends the reason, the line and the base stage', async () => {
        const onDone = vi.fn();
        act.mockImplementation(async () => reply({ reapplyAfter: '2026-11-01T12:00:00.000Z' }));
        render(<DeclineDialog open applicant={{ caseId: CASE, name: 'Jeneth Okorie', stageId: STAGE }} cooldownDays={14} now={NOW} act={act} onDone={onDone} onClose={vi.fn()} />);
        expect(screen.getByTestId('decline-dialog-cooldown')).toHaveTextContent('They may apply again from 1 Nov 2026.');
        expect(screen.getByTestId('decline-dialog-submit')).toBeDisabled();
        fireEvent.change(screen.getByTestId('decline-dialog-reason'), { target: { value: 'No handle verification.' } });
        fireEvent.change(screen.getByTestId('decline-dialog-shown'), { target: { value: 'Verify your handle and apply again.' } });
        fireEvent.click(screen.getByTestId('decline-dialog-submit'));
        await waitFor(() => expect(onDone).toHaveBeenCalledWith('Declined. They may apply again from 1 Nov 2026.'));
        expect(act).toHaveBeenCalledTimes(1);
        expect(act).toHaveBeenCalledWith('hr:decline_application', { caseId: CASE, reason: 'No handle verification.', shown: 'Verify your handle and apply again.', baseStageId: STAGE });
    });

    it('a viewer who cannot read the cooldown is told the date comes after; no cooldown is "whenever"', () => {
        expect(cooldownWords(null, NOW)).toBe("The organisation's cooldown sets when they may apply again. The date is shown once you decline.");
        expect(cooldownWords(0, NOW)).toBe('They may apply again whenever they like.');
    });

    it('a refusal is the server\'s words, and nothing closes', async () => {
        const onDone = vi.fn();
        act.mockImplementation(async () => { throw Object.assign(new Error('This case is decided.'), { code: 'CASE_DECIDED' }); });
        render(<DeclineDialog open applicant={{ caseId: CASE, name: 'Jeneth Okorie', stageId: STAGE }} cooldownDays={null} now={NOW} act={act} onDone={onDone} onClose={vi.fn()} />);
        fireEvent.change(screen.getByTestId('decline-dialog-reason'), { target: { value: 'Duplicate.' } });
        fireEvent.click(screen.getByTestId('decline-dialog-submit'));
        await waitFor(() => expect(screen.getByTestId('recruitment-dialog-refusal')).toHaveTextContent('This case is decided.'));
        expect(onDone).not.toHaveBeenCalled();
    });
});

describe('Accept: the seat said before the click, the backfill asked', () => {
    const external = { caseId: CASE, name: 'Nils Aberg', stageId: STAGE, internal: false, hasAccount: true, positions: [] };

    it('says how many seats are left before the click, and at the limit that it is refused', () => {
        const { unmount } = render(<AcceptDialog open applicant={external} memberCount={18} memberLimit={20} act={act} onDone={vi.fn()} onClose={vi.fn()} />);
        expect(screen.getByTestId('accept-dialog-capacity')).toHaveTextContent('They take one of your 2 spare member seats (18 of 20 seats used).');
        unmount();
        render(<AcceptDialog open applicant={external} memberCount={20} memberLimit={20} act={act} onDone={vi.fn()} onClose={vi.fn()} />);
        expect(screen.getByTestId('accept-dialog-capacity')).toHaveTextContent('You have no spare member seats (20 of 20 seats used). Accepting them is refused until one frees up.');
        expect(act).not.toHaveBeenCalled();
    });

    it('no limit, no account yet, and a member moving each say so', () => {
        expect(capacityWords({ internal: false, hasAccount: true, count: 5, limit: null })).toBe('They take a member seat. Your organisation has no member limit.');
        expect(capacityWords({ internal: false, hasAccount: false, count: 5, limit: 20 })).toBe('They have no account here yet, so no member seat is taken now.');
        expect(capacityWords({ internal: true, hasAccount: true, count: 20, limit: 20 })).toBe("They're already a member, so no member seat is taken.");
    });

    it('a member moving: the position they leave is asked before the click, sent, and the backfill asked after', async () => {
        const onAdvertise = vi.fn();
        act.mockImplementation(async () => reply({ backfill: { positionId: 7, positionName: 'Dispatcher', advertise: null } }));
        render(<AcceptDialog
            open
            applicant={{ ...external, internal: true, positions: [{ id: 7, name: 'Dispatcher' }, { id: 8, name: 'Medic' }] }}
            memberCount={20} memberLimit={20} act={act} onAdvertise={onAdvertise} onDone={vi.fn()} onClose={vi.fn()}
        />);
        expect(screen.getByTestId('accept-dialog-backfill')).toHaveTextContent('It falls vacant. You are asked next whether to advertise it; nothing is published for you.');
        fireEvent.change(screen.getByTestId('accept-dialog-vacate'), { target: { value: '7' } });
        fireEvent.click(screen.getByTestId('accept-dialog-submit'));
        await waitFor(() => expect(screen.getByTestId('accept-backfill')).toBeInTheDocument());
        expect(act).toHaveBeenCalledWith('hr:accept_application', { caseId: CASE, baseStageId: STAGE, vacatePositionId: 7 });
        expect(screen.getByText('Dispatcher is vacant now')).toBeInTheDocument();
        fireEvent.click(screen.getByTestId('accept-backfill-advertise'));
        expect(onAdvertise).toHaveBeenCalledTimes(1);
    });

    it('without the vacancy permission the backfill question offers no Post a vacancy (hidden, never greyed)', async () => {
        act.mockImplementation(async () => reply({ backfill: { positionId: 7, positionName: 'Dispatcher', advertise: null } }));
        render(<AcceptDialog open applicant={{ ...external, internal: true, positions: [{ id: 7, name: 'Dispatcher' }] }} memberCount={1} memberLimit={20} act={act} onDone={vi.fn()} onClose={vi.fn()} />);
        fireEvent.change(screen.getByTestId('accept-dialog-vacate'), { target: { value: '7' } });
        fireEvent.click(screen.getByTestId('accept-dialog-submit'));
        await waitFor(() => expect(screen.getByTestId('accept-backfill')).toBeInTheDocument());
        expect(screen.queryByTestId('accept-backfill-advertise')).toBeNull();
    });

    it('an applicant joining sends no position; a refusal at the cap is the server\'s words', async () => {
        act.mockImplementation(async () => { throw Object.assign(new Error('The organisation is at its member limit (20 of 20). Accepting them would add a member.'), { code: 'HIRE_AT_CAP' }); });
        render(<AcceptDialog open applicant={external} memberCount={19} memberLimit={20} act={act} onDone={vi.fn()} onClose={vi.fn()} />);
        expect(screen.queryByTestId('accept-dialog-backfill')).toBeNull();
        fireEvent.click(screen.getByTestId('accept-dialog-submit'));
        await waitFor(() => expect(screen.getByTestId('recruitment-dialog-refusal')).toHaveTextContent('The organisation is at its member limit (20 of 20). Accepting them would add a member.'));
        expect(act).toHaveBeenCalledWith('hr:accept_application', { caseId: CASE, baseStageId: STAGE });
    });
});

describe('the lifted-ban line', () => {
    const ban = { liftedAt: '2026-08-03T10:00:00Z', liftReason: 'appeal upheld', reason: 'Griefing in the hangar' };
    it('says the lift to the recruiter, and the ban\'s own reason only to an admin:user:ban holder', () => {
        expect(liftedBanWords(ban, false)).toBe('Banned here before, lifted 3 Aug 2026, appeal upheld');
        expect(liftedBanWords(ban, true)).toBe("Banned here before, lifted 3 Aug 2026, appeal upheld. The ban's reason: Griefing in the hangar");
    });
});
