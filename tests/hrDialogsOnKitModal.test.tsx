import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';

// =============================================================================
// The sweep: the last four v15 WindowFrame dialogs (components/modals/hr) on the kit Modal. Each is a native <dialog> (the
// top layer, the platform's Esc and focus), the three that hold case content mark themselves classified for the report's
// picture, every field and act is kept, and a refusal is said INSIDE the dialog, which stays open with what was typed:
// never a toast, which the dialog's backdrop would hide.
// =============================================================================

const h = vi.hoisted(() => ({
    rpc: vi.fn(async (..._a: unknown[]): Promise<unknown> => ({})),
    refreshHR: vi.fn(async () => undefined),
    addToast: vi.fn(),
    setHrJobs: vi.fn(),
}));

vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, refreshHR: h.refreshHR }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
// Reschedule names a saved lead and panel from the roster.
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ units: [{ id: 1, name: 'Alpha Wing', sortOrder: 1 }], members: [{ id: 9, name: 'Former Panellist', avatarUrl: '' }] }),
}));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((s?: string | null) => `at ${String(s ?? '')}`, { date: (s?: string | null) => String(s ?? ''), time: () => '02:41', prefs: {} });
    return { useFormatDate: () => fmt, useAuth: () => ({ hasPermission: () => true, currentUser: { id: 7 } }) };
});
vi.mock('../contexts/HRContext', () => ({
    useHR: () => ({
        hrApplicants: [{ id: 'app-1', applicantName: 'Nils Aberg', rsiHandle: 'nils', status: 'Applied' }],
        hrTemplates: [{ id: 3, name: 'Standard screen' }],
        hrPositions: [{ id: 9, name: 'Pilot', department: 'Alpha Wing', description: 'Flies.' }],
        setHrJobs: h.setHrJobs,
    }),
}));
// The real chips read the roster and the navigation; these carry the name, as the real ones do.
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ person, mark }: { person?: { name: string }; mark?: string }) => <span data-testid="member-chip">{person?.name}{mark ? ` (${mark})` : ''}</span>,
    MemberAvatar: () => null,
}));

const { default: CreateJobModal } = await import('../components/modals/hr/CreateJobModal');
const { default: ScheduleInterviewModal } = await import('../components/modals/hr/ScheduleInterviewModal');

const dialog = () => document.querySelector('dialog') as HTMLDialogElement;
const person = (id: number, name: string) => ({ id, name, avatarUrl: '' });

beforeEach(() => {
    cleanup();
    h.rpc.mockReset();
    h.rpc.mockImplementation(async () => ({}));
    h.addToast.mockReset();
    h.setHrJobs.mockReset();
});

describe('each is the kit Modal on a native dialog, the case dialogs marked classified', () => {
    it('the vacancy form is a dialog and a real form; it holds no case content', () => {
        render(<CreateJobModal isOpen onClose={vi.fn()} />);
        expect(dialog()).not.toBeNull();
        expect(dialog().open).toBe(true);
        expect(dialog().querySelector('form')).not.toBeNull();
        expect(dialog().getAttribute('data-capture-view')).toBeNull();
    });

    // The investigation window is gone; an investigation opens as its own case page (tests/captureLeakSurfaces.test.tsx).
    it('the schedule is marked classified', async () => {
        h.rpc.mockImplementation(async () => []);
        render(<ScheduleInterviewModal isOpen onClose={vi.fn()} applicant={null} />);
        await waitFor(() => expect(dialog()?.getAttribute('data-capture-view')).toBe('classified'));
    });
});

describe('the vacancy form keeps every field and says a refusal inside itself', () => {
    it('sends what the form holds, the closing day to its end, and closes on success', async () => {
        const onClose = vi.fn();
        h.rpc.mockImplementation(async () => ({ id: 'job-1' }));
        render(<CreateJobModal isOpen onClose={onClose} />);
        const d = within(dialog());
        fireEvent.change(d.getByLabelText(/Linked role/), { target: { value: '9' } });
        fireEvent.change(screen.getByTestId('vacancy-mode'), { target: { value: 'nomination' } });
        fireEvent.change(screen.getByTestId('vacancy-seats'), { target: { value: '2' } });
        fireEvent.change(screen.getByTestId('vacancy-closes'), { target: { value: '2026-12-01' } });
        fireEvent.change(screen.getByTestId('vacancy-commitment'), { target: { value: 'Two nights a week' } });
        fireEvent.change(screen.getByTestId('vacancy-reader'), { target: { value: 'the wing lead' } });
        const req = d.getByLabelText('Requirements');
        fireEvent.change(req, { target: { value: 'A ship' } });
        fireEvent.keyDown(req, { key: 'Enter' });
        expect(d.getByRole('list', { name: 'Requirements' })).toHaveTextContent('A ship');
        fireEvent.submit(dialog().querySelector('form')!);
        await waitFor(() => expect(onClose).toHaveBeenCalled());
        expect(h.rpc).toHaveBeenCalledWith('hr:create_job', expect.objectContaining({
            title: 'Pilot', department: 'Alpha Wing', description: 'Flies.', requirements: ['A ship'], positionId: 9, mode: 'nomination',
            seats: 2, closesAt: '2026-12-01T23:59:59.000Z', commitment: 'Two nights a week', readerLabel: 'the wing lead',
        }));
    });

    it("a refusal is the server's words in the dialog, which stays open; no toast", async () => {
        const onClose = vi.fn();
        h.rpc.mockImplementation(async () => { throw new Error('The closing day has passed.'); });
        render(<CreateJobModal isOpen onClose={onClose} job={{ id: 1, title: 'Pilot', department: 'Alpha Wing', description: 'Flies.', requirements: [], status: 'Open', positionId: 9 } as never} />);
        fireEvent.submit(dialog().querySelector('form')!);
        await waitFor(() => expect(within(dialog()).getByRole('alert')).toHaveTextContent('The closing day has passed.'));
        expect(onClose).not.toHaveBeenCalled();
        expect(h.addToast).not.toHaveBeenCalled();
        expect(dialog().open).toBe(true);
    });
});

describe('the schedule keeps its fields and says what is missing inside itself', () => {
    it('an ad hoc entry with no handle is refused in words and nothing is sent', async () => {
        render(<ScheduleInterviewModal isOpen onClose={vi.fn()} applicant={null} />);
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('hr:get_eligible_officers', { scope: 'interviewer' }));
        fireEvent.click(within(dialog()).getByRole('radio', { name: 'Ad hoc entry' }));
        fireEvent.submit(dialog().querySelector('form')!);
        await waitFor(() => expect(within(dialog()).getByRole('alert')).toHaveTextContent('An ad hoc interview needs the RSI handle.'));
        // The kit's refusal slot: outside the scrolling body, so a tall form scrolled to the top still shows it.
        const scroller = within(dialog()).getByLabelText(/Protocol/).closest('.overflow-y-auto');
        expect(scroller).not.toBeNull();
        expect(scroller!.contains(within(dialog()).getByRole('alert'))).toBe(false);
        expect(h.rpc.mock.calls.map((c) => c[0])).toEqual(['hr:get_eligible_officers']);
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('the panel is people (MemberChip), each removable; the schedule sends the subject, protocol, lead, panel and time', async () => {
        h.rpc.mockImplementation(async (action: unknown) => (action === 'hr:get_eligible_officers' ? [person(7, 'Lead Officer'), person(8, 'Panel One')] : {}));
        const onClose = vi.fn();
        render(<ScheduleInterviewModal isOpen onClose={onClose} applicant={{ id: 'app-1', applicantName: 'Nils Aberg' } as never} />);
        const d = within(dialog());
        await waitFor(() => expect(d.getByLabelText(/Add to the panel/)).toBeInTheDocument());
        fireEvent.change(d.getByLabelText(/Protocol/), { target: { value: '3' } });
        fireEvent.change(d.getByLabelText(/Lead interviewer/), { target: { value: '7' } });
        fireEvent.change(d.getByLabelText(/Add to the panel/), { target: { value: '8' } });
        expect(d.getByRole('list', { name: 'Panel' })).toHaveTextContent('Panel One');
        expect(d.getAllByTestId('member-chip').map((c) => c.textContent)).toEqual(['Panel One']);
        // Nobody left to add: the select is gone, and the chips keep a heading of their own.
        expect(d.queryByLabelText(/Add to the panel/)).toBeNull();
        expect(d.getByRole('group', { name: 'Panel' })).toHaveTextContent('Panel One');
        fireEvent.change(d.getByLabelText(/Date and time/), { target: { value: '2026-12-01T20:00' } });
        fireEvent.submit(dialog().querySelector('form')!);
        await waitFor(() => expect(onClose).toHaveBeenCalled());
        expect(h.rpc).toHaveBeenCalledWith('hr:create_interview', expect.objectContaining({ applicationId: 'app-1', templateId: 3, interviewerId: 7, panelMemberIds: [8] }));
    });
});

// Reschedule opens on the sheet's protocol, lead, panel and slot (InterviewEdit), never the v15 bundle's interview.
describe('Reschedule opens on the sheet and sends the change to hr:update_interview', () => {
    const edit = { id: 'iv-1', candidateName: 'Nils Aberg', templateId: 3, interviewerId: 7, panelIds: [7, 8, 9], scheduledAt: '2026-12-01T09:00:00.000Z' };

    it('the protocol, the lead and the panel are set (a saved panellist no longer eligible still shown and removable)', async () => {
        h.rpc.mockImplementation(async (action: unknown) => (action === 'hr:get_eligible_officers' ? [person(7, 'Lead Officer'), person(8, 'Panel One')] : {}));
        render(<ScheduleInterviewModal isOpen onClose={vi.fn()} applicant={null} editingInterview={edit} />);
        const d = within(dialog());
        await waitFor(() => expect(d.getAllByTestId('member-chip').map((c) => c.textContent)).toEqual(['Panel One', 'Former Panellist']));
        expect(d.getByText('Nils Aberg')).toBeInTheDocument();
        expect((d.getByLabelText(/Protocol/) as HTMLSelectElement).value).toBe('3');
        expect((d.getByLabelText(/Lead interviewer/) as HTMLSelectElement).value).toBe('7');
        expect(d.getByRole('button', { name: 'Remove Former Panellist from the panel' })).toBeInTheDocument();
    });

    it('with nobody left to add, the chosen panel still has its heading (the select was its only label)', async () => {
        h.rpc.mockImplementation(async (action: unknown) => (action === 'hr:get_eligible_officers' ? [person(7, 'Lead Officer'), person(8, 'Panel One')] : {}));
        render(<ScheduleInterviewModal isOpen onClose={vi.fn()} applicant={null} editingInterview={edit} />);
        const d = within(dialog());
        await waitFor(() => expect(d.getAllByTestId('member-chip')).toHaveLength(2));
        expect(d.queryByLabelText(/Add to the panel/)).toBeNull();
        // The panel keeps a heading of its own (the kit Field, merged with the People sweep's fix of the same item).
        expect(dialog().querySelector('ul[aria-label="Panel"]')).not.toBeNull();
        expect(Array.from(dialog().querySelectorAll('label, legend, span, p, div')).some((n) => n.childElementCount === 0 && n.textContent?.trim() === 'Panel')).toBe(true);
    });

    it('Save sends the interview, its protocol, lead, slot and panel (the lead never on the panel)', async () => {
        h.rpc.mockImplementation(async (action: unknown) => (action === 'hr:get_eligible_officers' ? [person(7, 'Lead Officer'), person(8, 'Panel One')] : {}));
        const onClose = vi.fn();
        render(<ScheduleInterviewModal isOpen onClose={onClose} applicant={null} editingInterview={edit} />);
        const d = within(dialog());
        await waitFor(() => expect(d.getAllByTestId('member-chip')).toHaveLength(2));
        fireEvent.click(d.getByRole('button', { name: 'Remove Former Panellist from the panel' }));
        fireEvent.change(d.getByLabelText(/Date and time/), { target: { value: '2026-12-02T20:00' } });
        fireEvent.submit(dialog().querySelector('form')!);
        await waitFor(() => expect(onClose).toHaveBeenCalled());
        expect(h.rpc).toHaveBeenCalledWith('hr:update_interview', {
            interviewId: 'iv-1',
            updates: { templateId: 3, interviewerId: 7, scheduledAt: new Date('2026-12-02T20:00').toISOString(), panelMemberIds: [8] },
        });
    });
});

