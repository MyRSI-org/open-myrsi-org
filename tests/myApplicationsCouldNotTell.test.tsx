// A list is drawn only once its read has arrived. The server leaves `applicants` (and the interviews that hang off
// them) off the hr answer when the reader's own read fails, never an empty list; HRContext records what has been
// read; My applications says "Loading" before any answer and "couldn't be read" after one that came without it,
// never "No applications yet" for a list it could not tell.
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, fireEvent, within } from '@testing-library/react';

const h = vi.hoisted(() => ({
    hr: {} as Record<string, unknown>,
    setter: null as null | ((data: unknown) => void),
}));

vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: async () => null }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openMeRequest: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: async () => true }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openCreateJobModal: vi.fn() }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 7 } }),
    useFormatDate: () => (v: string) => v,
}));
vi.mock('../contexts/DataCoreContext', () => ({
    useDataCore: () => ({ registerSliceSetter: (_k: string, fn: (data: unknown) => void) => { h.setter = fn; return () => undefined; } }),
}));

const { HRProvider, useHR } = await import('../contexts/HRContext');
const { default: MyApplicationsTab } = await import('../components/views/hr/MyApplicationsTab');
const { default: MyTransfersTab } = await import('../components/views/hr/MyTransfersTab');
const { default: AdminJobsTab } = await import('../components/views/admin/AdminJobsTab');

const Probe: React.FC = () => {
    const hr = useHR();
    React.useEffect(() => { h.hr = hr as unknown as Record<string, unknown>; }, [hr]);
    return <output data-testid="read">{JSON.stringify(hr.hrRead)}</output>;
};
const ctx = () => h.hr as unknown as ReturnType<typeof useHR>;
const mount = () => render(<HRProvider><MyApplicationsTab /><Probe /></HRProvider>);
const answer = (hr: Record<string, unknown>) => act(() => { h.setter?.({ hr: { templates: [], jobs: [], positions: [], ...hr } }); });
const app = { id: 'a1b2c3d4-0000-4000-8000-000000000001', linkedUserId: 7, status: 'New', referralSource: null, createdAt: '2026-11-01T00:00:00.000Z' };

beforeEach(() => { h.setter = null; });

describe('My applications draws no confident empty for a list it could not tell', () => {
    it('before any hr answer: loading, never "No applications yet"', async () => {
        mount();
        expect(await screen.findByRole('status', { name: 'Loading your applications' })).toHaveAttribute('data-testid', 'my-applications-unread');
        expect(await screen.findByRole('status', { name: 'Loading your interviews' })).toHaveAttribute('data-testid', 'my-interviews-unread');
        expect(screen.queryByText('No applications yet')).toBeNull();
    });

    it('an answer without applicants: could not tell, for both lists; one with them: the honest empty', () => {
        mount();
        answer({ transfers: [] });
        expect(screen.getByTestId('my-applications-unread').textContent).toContain("Your applications couldn't be read");
        expect(screen.getByTestId('my-interviews-unread').textContent).toContain("Your interviews couldn't be read");
        expect(screen.queryByText('No applications yet')).toBeNull();
        answer({ applicants: [], interviews: [] });
        expect(screen.getByText('No applications yet')).toBeTruthy();
        expect(screen.getByText('No interviews scheduled')).toBeTruthy();
        expect(screen.queryByTestId('my-applications-unread')).toBeNull();
    });

    it('applications read, interviews not: the applications drawn, the interviews could not tell', () => {
        mount();
        answer({ applicants: [app] });
        expect(screen.getAllByText('REF: A1B2C3D4').length).toBeGreaterThan(0);
        expect(screen.getByTestId('my-interviews-unread').textContent).toContain("Your interviews couldn't be read");
    });

    it('a later answer missing the key keeps what was read (the list held, not reset to could-not-tell)', () => {
        mount();
        answer({ applicants: [], interviews: [] });
        answer({});
        expect(JSON.parse(screen.getByTestId('read').textContent ?? '{}')).toEqual({ answered: true, applicants: true, interviews: true, transfers: false, failed: false });
        expect(screen.getByText('No applications yet')).toBeTruthy();
    });
});

describe('My transfers and the vacancies, the same, and no wait for ever when hr never answers', () => {
    it('My transfers: loading, then could not tell for an answer without them, then the honest empty', async () => {
        render(<HRProvider><MyTransfersTab /><Probe /></HRProvider>);
        expect(await screen.findByRole('status', { name: 'Loading your transfers' })).toHaveAttribute('data-testid', 'my-transfers-unread');
        answer({ applicants: [], interviews: [] });
        expect(screen.getByTestId('my-transfers-unread').textContent).toContain("Your transfers couldn't be read");
        expect(screen.queryByText('No transfers yet')).toBeNull();
        answer({ transfers: [] });
        expect(screen.getByText('No transfers yet')).toBeTruthy();
    });

    it('the vacancies: none is "No vacancies yet" only once hr has answered', async () => {
        render(<HRProvider><AdminJobsTab /><Probe /></HRProvider>);
        expect(await screen.findByRole('status', { name: 'Loading the vacancies' })).toHaveAttribute('data-testid', 'vacancies-unread');
        expect(screen.queryByText('No vacancies yet')).toBeNull();
        answer({});
        expect(screen.getByText('No vacancies yet')).toBeTruthy();
    });

    it('a read that brought no answer ends the wait in words with Try again, which waits again; an answer clears it', async () => {
        mount();
        const asked = vi.fn(async () => undefined);
        act(() => { ctx().registerRefreshHR(asked); });
        act(() => { ctx().failHrRead(); });
        expect(screen.getByTestId('my-applications-unread').textContent).toContain("Your applications couldn't be read");
        await act(async () => { fireEvent.click(within(screen.getByTestId('my-applications-unread')).getByRole('button', { name: 'Try again' })); });
        expect(asked).toHaveBeenCalledTimes(1);
        expect(await screen.findByRole('status', { name: 'Loading your applications' })).toHaveAttribute('data-testid', 'my-applications-unread');
        act(() => { ctx().failHrRead(); });
        answer({ applicants: [], interviews: [] });
        expect(screen.getByText('No applications yet')).toBeTruthy();
        // A later read that fails keeps what was read.
        act(() => { ctx().failHrRead(); });
        expect(screen.getByText('No applications yet')).toBeTruthy();
    });
});
