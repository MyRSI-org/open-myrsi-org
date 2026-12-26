// Delete on a vacancy an application names is refused in words (lib/db/vacancies.ts assertNoApplicationNames, 409) and the
// screen said nothing, so Delete looked broken; a refused status change was as silent. Both are an error toast in the
// server's words now, and the vacancy stays as it was.
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { JobPostingStatus } from '../types';

const h = vi.hoisted(() => ({ rpc: vi.fn(), addToast: vi.fn(), setHrJobs: vi.fn(), jobs: [] as unknown[] }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrJobs: h.jobs, setHrJobs: h.setHrJobs, hrRead: { answered: true } }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: async () => true }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openCreateJobModal: vi.fn() }) }));

const { default: AdminJobsTab } = await import('../components/views/admin/AdminJobsTab');

beforeEach(() => {
    vi.clearAllMocks();
    h.jobs = [{ id: 'j1', title: 'Loadmaster', department: 'Cargo', description: '', status: JobPostingStatus.Open }];
});

describe('Manage vacancies says a refusal', () => {
    it("a refused delete: the server's words, nothing removed, the button ready again", async () => {
        h.rpc.mockRejectedValueOnce(new Error('Applications name this vacancy. Close it instead.'));
        render(<AdminJobsTab />);
        fireEvent.click(screen.getByRole('button', { name: 'Delete Loadmaster' }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Applications name this vacancy. Close it instead.', null, '', { variant: 'error' }));
        expect(h.rpc).toHaveBeenCalledWith('hr:delete_job', { id: 'j1' });
        expect(h.setHrJobs).not.toHaveBeenCalled();
        await waitFor(() => expect(screen.getByRole('button', { name: 'Delete Loadmaster' })).toBeEnabled());
    });

    it('a refused status change: the same, and a failure with no words of its own says ours', async () => {
        h.rpc.mockRejectedValueOnce(new Error('Failed to fetch'));
        render(<AdminJobsTab />);
        fireEvent.change(screen.getByRole('combobox', { name: 'Status of Loadmaster' }), { target: { value: JobPostingStatus.Closed } });
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith("That vacancy's status wasn't changed. Try again.", null, '', { variant: 'error' }));
        expect(h.setHrJobs).not.toHaveBeenCalled();
    });

    it('a delete that lands says nothing and takes the vacancy off', async () => {
        h.rpc.mockResolvedValueOnce({ success: true });
        render(<AdminJobsTab />);
        fireEvent.click(screen.getByRole('button', { name: 'Delete Loadmaster' }));
        await waitFor(() => expect(h.setHrJobs).toHaveBeenCalledTimes(1));
        expect(h.addToast).not.toHaveBeenCalled();
    });
});
