// The applicant's card. Four things only (the org's stages on a rail with theirs marked, who holds it, the queue place
// as a real number or nothing, the decline line with the date they may apply again), "Waiting on capacity" in a word,
// and Withdraw. Nothing else of the file reaches the screen, whatever the wire carries.
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, cleanup, waitFor, fireEvent, screen } from '@testing-library/react';
import { ApplicantCard } from '../components/views/peopleOps/applicant/ApplicantCard';
import { landMyApplication, railOf, type MyApplicationView } from '../components/views/peopleOps/applicant/applicantModel';
import type { OpeningsRead } from '../components/views/peopleOps/openings/openingsModel';

// The discard question (useDiscardQuestion) asks through useNotification's confirm.
vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));

const NOW = Date.parse('2026-10-18T12:00:00Z');
const STAGES = ['Applied', 'Read', 'Chat', 'Decided'];
const base = {
    id: 'case-1', status: 'Read', createdAt: '2026-10-01T00:00:00Z', stage: 'Read', holder: 'Rhea Voss', queuePlace: 4,
    declinedLine: null, reapplyAfter: null, stages: STAGES, waitingOnCapacity: false,
};
const act = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({}));
const confirm = vi.fn(async () => true);
const onChanged = vi.fn();
const loadOpenings = vi.fn(async (): Promise<OpeningsRead> => ({ audience: 'client', rows: [], meta: null, policy: { general: true, named: true, sponsorship: 'not_required' } }));

function show(wire: Record<string, unknown> | null) {
    const application = landMyApplication(wire);
    return render(
        <ApplicantCard application={application} orgName="Lyra Rescue" now={NOW} act={act} loadOpenings={loadOpenings} confirm={confirm} onToast={vi.fn()} onChanged={onChanged} />,
    );
}

beforeEach(() => { cleanup(); vi.clearAllMocks(); });

describe('four things only', () => {
    it('the org\'s stages on the rail with theirs current, who holds it, their place; nothing else from the file', () => {
        const wire = { ...base, notes: 'RECRUITER NOTES', matchMet: 1, sponsor: 'Mira Sovik', sensitivity: 'restricted', outcomeReason: 'STAFF REASON' };
        expect(Object.keys(landMyApplication(wire) as MyApplicationView).sort()).toEqual(
            ['declinedLine', 'holder', 'id', 'queuePlace', 'reapplyAfter', 'stage', 'stages', 'status', 'waitingOnCapacity'],
        );
        const { container } = show(wire);
        expect(screen.getByTestId('applicant-holder')).toHaveTextContent('Rhea Voss is reviewing it.');
        const rail = screen.getByTestId('applicant-rail');
        for (const s of STAGES) expect(rail).toHaveTextContent(s);
        expect(rail.querySelector('[aria-current="step"]')).toHaveTextContent('Read');
        expect(screen.getByTestId('applicant-queue')).toHaveTextContent('4th in the queue');
        for (const secret of ['RECRUITER NOTES', 'Mira Sovik', 'restricted', 'STAFF REASON', '1 of']) expect(container.textContent).not.toContain(secret);
        // Never the decline block on an open application, never a capacity word the server did not say.
        expect(screen.queryByTestId('applicant-declined')).toBeNull();
        expect(screen.queryByTestId('applicant-capacity')).toBeNull();
    });

    it('nobody holding it reads as nobody; no place is no number (never a guess)', () => {
        show({ ...base, holder: null, queuePlace: null });
        expect(screen.getByTestId('applicant-holder')).toHaveTextContent('Unassigned');
        expect(screen.queryByTestId('applicant-queue')).toBeNull();
    });

    it('Waiting on capacity is drawn only when the server says so', () => {
        show({ ...base, waitingOnCapacity: true });
        expect(screen.getByTestId('applicant-capacity')).toHaveTextContent('On hold: the org is full. You keep your place.');
        cleanup();
        show({ ...base, waitingOnCapacity: null });
        expect(screen.queryByTestId('applicant-capacity')).toBeNull();
    });
});

describe('the decline line and the cooldown date', () => {
    const declined = { ...base, status: 'Declined', holder: null, queuePlace: null, declinedLine: 'Come back when you can fly two nights a week.' };

    it('the line written for them and "You can apply again from <date>", and no way to apply before it', () => {
        show({ ...declined, reapplyAfter: '2026-11-03T00:00:00.000Z' });
        expect(screen.getByTestId('applicant-declined-line')).toHaveTextContent('Come back when you can fly two nights a week.');
        expect(screen.getByTestId('applicant-reapply')).toHaveTextContent(/You can apply again from 3 Nov 2026/);
        expect(screen.queryByTestId('apply-to-join')).toBeNull();
        expect(screen.queryByTestId('applicant-withdraw')).toBeNull();
    });

    it('once the date has passed: Apply again, which opens the org\'s openings', async () => {
        show({ ...declined, reapplyAfter: '2026-10-01T00:00:00.000Z' });
        expect(screen.queryByTestId('applicant-reapply')).toBeNull();
        fireEvent.click(screen.getByTestId('apply-to-join'));
        await waitFor(() => expect(loadOpenings).toHaveBeenCalledTimes(1));
        expect(await screen.findByTestId('client-apply-general')).toBeInTheDocument();
    });

    // A decline never marks the stages they did not reach as done; it is its own panel.
    it('a decision that ended without them draws no rail, only the decline panel; an accepted one walks to its end', () => {
        expect(railOf(landMyApplication({ ...declined, stage: 'Read' })!)).toBeNull();
        expect(railOf(landMyApplication({ ...declined, status: 'Withdrawn' })!)).toBeNull();
        show({ ...declined, reapplyAfter: '2026-11-03T00:00:00.000Z' });
        expect(screen.queryByTestId('applicant-rail')).toBeNull();
        expect(screen.getByTestId('applicant-declined')).toHaveTextContent('Declined');
        const accepted = railOf(landMyApplication({ ...declined, status: 'Accepted' })!);
        expect(accepted?.current).toBe('3');
        expect(accepted?.done).toEqual(['0', '1', '2', '3']);
    });
});

describe('Withdraw', () => {
    it('an open application: Withdraw confirms, sends hr:withdraw_request for this case, and re-reads', async () => {
        show(base);
        fireEvent.click(screen.getByTestId('applicant-withdraw'));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:withdraw_request', { caseId: 'case-1' }));
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(onChanged).toHaveBeenCalledTimes(1);
    });

    it('declining the confirm sends nothing', async () => {
        confirm.mockResolvedValueOnce(false);
        show(base);
        fireEvent.click(screen.getByTestId('applicant-withdraw'));
        await waitFor(() => expect(confirm).toHaveBeenCalled());
        expect(act).not.toHaveBeenCalled();
    });
});
