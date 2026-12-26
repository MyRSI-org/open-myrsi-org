import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import React from 'react';
import { ServiceRequestStatus } from '../types';
import { REPUTATION_EXPLAINER } from '../lib/clientThread';

// =============================================================================
// My account — the fourth client destination
// =============================================================================
// Rendered against mocked contexts and pinned by driving the UI. What is pinned:
//   - the identity row: name, @handle, the one word "Client" — never a rank, an office or a
//     roster line;
//   - the reputation card reads the client's own rows for its history and calls the number
//     "reputation"; "standing" appears only inside the substrate's explainer, as the org's;
//   - WHAT THIS ACCOUNT COSTS quotes the substrate;
//   - the membership card is the applicant's card when an application exists (and no Apply button), otherwise
//     "Apply to join" opens the org's openings and the one apply form (hr:apply), mounted here.
//   - "Settings" opens the profile page, where the settings already live;
//   - the words canvas 4d forbids are absent.

const h = vi.hoisted(() => ({
    currentUser: null as Record<string, unknown> | null,
    rows: [] as unknown[],
    /** What hr:my_application answers — the self-scoped read the card makes (a Client never receives the hr subset). */
    myApplication: null as Record<string, unknown> | null,
    rpcAction: vi.fn(),
    brandingConfig: { name: 'Lyra Org' } as Record<string, unknown>,
    setActiveView: vi.fn(),
    act: vi.fn(),
    readOpenings: vi.fn(),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.currentUser, hasPermission: () => false }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ hydratedServiceRequests: h.rows, rpcAction: h.rpcAction }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: h.brandingConfig }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: h.setActiveView }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
// The card's writes and the openings read are People Ops' client; the server is not here.
vi.mock('../components/views/peopleOps/peopleOpsClient', async (o) => ({
    ...(await o<Record<string, unknown>>()), peopleOpsAct: h.act, readOpenings: h.readOpenings,
}));

const ClientAccountView = (await import('../components/views/client/ClientAccountView')).default;

const client = { id: 7, name: 'Tala Renn', rsiHandle: 'tala', avatarUrl: '/t.png', role: 'Client', reputation: 58, permissions: [] as string[] };

const row = (id: string, status: ServiceRequestStatus, clientId = 7) => ({
    id, clientId, serviceType: 'Medical evac', location: 'Daymar', description: 'x', status,
    urgency: 'Medium', threatLevel: 'None', createdAt: '2026-09-10T00:00:00.000Z', updatedAt: '2026-09-11T00:00:00.000Z',
    rated: false, assignedMembers: [], assignedMemberIds: [], statusHistory: [],
});

const FORBIDDEN = /\bplans?\b|upgrade|billing|\bseats?\b|\branks?\b|roster|\bmodule\b|\boffice\b/i;

beforeEach(() => {
    vi.clearAllMocks();
    h.currentUser = { ...client };
    h.rows = [];
    h.myApplication = null;
    h.rpcAction.mockImplementation(async (action: string) => (action === 'hr:my_application' ? h.myApplication : undefined));
    h.act.mockResolvedValue({ caseId: 'c-1' });
    h.readOpenings.mockResolvedValue({
        audience: 'client', meta: null, policy: { general: true, named: true, sponsorship: 'not_required' },
        rows: [{ id: 'v1', title: 'Field medic', department: 'Medical', description: 'Calm on comms.', closesAt: null, commitment: 'One night a week', readerLabel: 'the recruiting officer' }],
    });
});

const APPLICATION = { id: 'f9e8d7c6-1111', status: 'Chat', createdAt: '2026-09-02T00:00:00.000Z', stage: 'Chat', holder: 'Rhea Voss', queuePlace: 4, declinedLine: null, reapplyAfter: null, stages: ['Applied', 'Read', 'Chat', 'Decided'], waitingOnCapacity: false };
afterEach(cleanup);

describe('who you are', () => {
    it('shows the name, the handle and the one word "Client"', () => {
        render(<ClientAccountView />);
        const who = screen.getByRole('region', { name: 'Who you are' });
        expect(within(who).getByRole('heading', { level: 2, name: 'Tala Renn' })).toBeInTheDocument();
        // The page's one h1 is its header, My account (the top bar names no view).
        expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['My account']);
        expect(screen.getByRole('heading', { level: 1 }).closest('[data-module-header]')).not.toBeNull();
        expect(who).toHaveTextContent('@tala');
        expect(who).toHaveTextContent('Client');
        expect(who.querySelector('img')).toHaveAttribute('src', '/t.png');
    });

    it('renders nothing without a signed-in user', () => {
        h.currentUser = null;
        const { container } = render(<ClientAccountView />);
        expect(container).toBeEmptyDOMElement();
    });
});

describe('the reputation card and what the account costs', () => {
    it('reads the client\'s own rows for its history and calls the number reputation', () => {
        h.rows = [row('SR-A', ServiceRequestStatus.Success), row('SR-B', ServiceRequestStatus.Cancelled), row('SR-X', ServiceRequestStatus.Success, 9)];
        render(<ClientAccountView />);
        const card = screen.getByRole('region', { name: 'Your reputation here' });
        expect(within(card).getByTestId('reputation-readout')).toHaveTextContent('58 / 100 · NEUTRAL');
        expect(within(card).getByRole('meter', { name: 'Reputation' })).toHaveAttribute('aria-valuenow', '58');
        expect(card).toHaveTextContent(`2 requests, 1 completed, 1 stood down. ${REPUTATION_EXPLAINER}`);
        // "standing" only inside the explainer, as the org's.
        expect(document.body.textContent!.replace(REPUTATION_EXPLAINER, '')).not.toMatch(/standing/i);
    });

    it('is NEW with a dash until there is history here — no rows and the default score', () => {
        h.currentUser = { ...client, reputation: 50 };
        render(<ClientAccountView />);
        expect(screen.getByTestId('reputation-readout')).toHaveTextContent('· / 100 · NEW');
        expect(screen.queryByTestId('reputation-marker')).toBeNull();
    });

    // The client app says nothing about money anywhere — no cost card here either.
    it('never carries WHAT THIS ACCOUNT COSTS', () => {
        render(<ClientAccountView />);
        expect(screen.queryByRole('region', { name: 'What this account costs' })).toBeNull();
        expect(document.body.textContent).not.toMatch(/costs|money|\bplans?\b/i);
    });
});

describe('membership', () => {
    it('with no application: "Apply to join" opens the org\'s external openings and the general path, mounted on this surface', async () => {
        render(<ClientAccountView />);
        const card = screen.getByRole('region', { name: 'Membership' });
        await waitFor(() => expect(h.rpcAction).toHaveBeenCalledWith('hr:my_application', {}));
        await waitFor(() => expect(card).toHaveTextContent('Apply to join Lyra Org as a member.'));
        expect(screen.queryByTestId('client-openings')).toBeNull();
        fireEvent.click(within(card).getByRole('button', { name: 'Apply to join' }));
        const chooser = await screen.findByTestId('client-openings');
        expect(chooser).toHaveTextContent('Field medic');
        expect(chooser).toHaveTextContent('Read by the recruiting officer');
        expect(screen.getByTestId('client-apply-general')).toBeInTheDocument();
    });

    // The card reads the caller's OWN application through hr:my_application — the hr subset is
    // hr:view-gated and a Client never receives it, so a card fed from useHR() could never
    // show a status (the branch was unreachable until this read existed).
    it('with an application: the applicant\'s card (who holds it, the queue place), and no Apply button', async () => {
        h.myApplication = { ...APPLICATION };
        render(<ClientAccountView />);
        const card = screen.getByRole('region', { name: 'Membership' });
        await waitFor(() => expect(within(card).getByTestId('applicant-holder')).toHaveTextContent('Rhea Voss is reading it.'));
        expect(within(card).getByTestId('applicant-queue')).toHaveTextContent('4th in the queue');
        expect(within(card).queryByRole('button', { name: 'Apply to join' })).toBeNull();
    });

    it('applying for an opening sends hr:apply for it, and the card re-reads and shows the new application', async () => {
        render(<ClientAccountView />);
        await waitFor(() => expect(h.rpcAction).toHaveBeenCalledTimes(1));
        fireEvent.click(await screen.findByRole('button', { name: 'Apply to join' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Apply for this' }));
        fireEvent.change(screen.getByTestId('apply-statement'), { target: { value: 'I fly medevac.' } });
        h.myApplication = { ...APPLICATION, stage: 'Applied', status: 'Applied', holder: null, queuePlace: 2 };
        fireEvent.click(screen.getByTestId('apply-submit'));
        await waitFor(() => expect(h.act).toHaveBeenCalledWith('hr:apply', { vacancyId: 'v1', statement: 'I fly medevac.' }));
        await waitFor(() => expect(screen.getByTestId('applicant-holder')).toHaveTextContent('Nobody has picked it up yet.'));
        expect(h.rpcAction).toHaveBeenCalledTimes(2);
    });

    // An applicant with an open application must never be told to apply while the read is out or failed.
    it('while the read is out: "Reading your application", never Apply to join', async () => {
        h.rpcAction.mockImplementationOnce(() => new Promise(() => undefined));
        render(<ClientAccountView />);
        const card = screen.getByRole('region', { name: 'Membership' });
        await waitFor(() => expect(h.rpcAction).toHaveBeenCalledWith('hr:my_application', {}));
        const reading = await within(card).findByRole('status', { name: 'Reading your application' });
        expect(reading).toHaveAttribute('data-testid', 'application-reading');
        expect(within(card).queryByRole('button', { name: 'Apply to join' })).toBeNull();
        expect(card).not.toHaveTextContent('Apply to join');
    });

    it('a failed read says so with Try again, never Apply to join; Try again reads it again', async () => {
        h.rpcAction.mockRejectedValueOnce(new Error('403'));
        render(<ClientAccountView />);
        const card = screen.getByRole('region', { name: 'Membership' });
        expect(await within(card).findByText("Couldn't read your application.")).toBeInTheDocument();
        expect(within(card).queryByRole('button', { name: 'Apply to join' })).toBeNull();
        fireEvent.click(within(card).getByRole('button', { name: 'Try again' }));
        expect(await within(card).findByRole('button', { name: 'Apply to join' })).toBeInTheDocument();
        expect(h.rpcAction).toHaveBeenCalledTimes(2);
    });
});

describe('settings', () => {
    it('"Settings" opens the profile page, where handle verification, notifications and the time format live', () => {
        render(<ClientAccountView />);
        const card = screen.getByRole('region', { name: 'Settings' });
        expect(card).toHaveTextContent('Handle verification, notifications and your time format.');
        fireEvent.click(within(card).getByRole('button', { name: 'Settings' }));
        expect(h.setActiveView).toHaveBeenCalledWith('profile');
    });
});

describe('never on a client surface (canvas 4d)', () => {
    it.each([
        ['no history, no application', () => undefined],
        ['history and an application', () => {
            h.rows = [row('SR-A', ServiceRequestStatus.Success), row('SR-B', ServiceRequestStatus.Failed)];
            h.myApplication = { ...APPLICATION, waitingOnCapacity: true };
        }],
    ])('%s: no plan / upgrade / billing / seat / rank / roster / module / office word anywhere, and "standing" only in the explainer', async (_label, arrange) => {
        arrange();
        render(<ClientAccountView />);
        await waitFor(() => expect(h.rpcAction).toHaveBeenCalled());
        const text = document.body.textContent!.replace(REPUTATION_EXPLAINER, '');
        expect(text).not.toMatch(FORBIDDEN);
        expect(text).not.toMatch(/standing/i);
    });
});
