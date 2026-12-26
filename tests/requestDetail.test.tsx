import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import { watchDialogCode } from './helpers/watchDialogCode';
import React from 'react';
import { commandKeyWords } from '../lib/readerKeys';
import { ServiceRequestStatus, UrgencyLevel, ThreatLevel, OperationStatus } from '../types';
import type { HydratedServiceRequest, ClientHistory, RequestRiskVerdict } from '../types';
import { SubjectChipGateContext } from '../components/shared/ui/surface/subjectChipGate';

// =============================================================================
// The request detail
// =============================================================================
// Rendered against mocked hooks, the way the shell's header is. What is pinned:
//   - the top line is the canvas's crumb — "Service requests › Medical · Lorville · REF-…" with
//     the pickup chip on the same line — never a hero, never a second header;
//   - the caution check is the rail's RISK VERDICT, drawn ONLY from a verdict the server sent an intel:view holder
//     (none sent is nothing to show: no rail, no line, never a withheld count); quietly: "On file as" and the
//     subject chip, the advisory leading the verdict in its own words; at WATCH or worse it asks why before the
//     rail's own Accept and Refuse (the status card's Accept steps aside; a fill writes the box; an empty reason is
//     refused in words); acts the viewer may not take are hidden; a check that did not run (the server's
//     not_checked, or the read rejected) is one dim status line, "Caution check did not run."; the requester never
//     sees it and never asks.
//   - the client card carries the canvas's readout ("58 / 100 · NEUTRAL", "No score yet · NEW"
//     until there is history with this org) with the POOR · NEUTRAL · TRUSTED track, and the
//     counts are the server's `clientHistory` — the org's WHOLE history with the client, off
//     the row or the once-per-open detail read (one read serves it and the caution match) —
//     with the loaded rows standing in only until it lands; the owner keeps the loaded rows'
//     counts and never asks — never a VIP pill, never NO-SHOWS or OWED (no data);
//   - FACTS is the five-cell strip (no PICKUP row — the chip carries it); ARRIVED BY is the
//     door's label; LAST MOVEMENT is the newest MOVEMENT (a note filed at the current status
//     is not one); the ladder lights `ladderStop(status)` and shows QUEUED under FILED while
//     the row carries a reason;
//   - the stand-down modal offers only the stand-down moves `allowedTransitions` permits,
//     refuses to submit without a reason, and passes the reason as the fifth argument;
//   - attach offers only in-org operations that are not Concluded and calls attachOperation;
//     a linked op shows its name and detaches with null; no operations slice ⇒ nothing;
//   - the mission log wears the canvas's verbs ("filed it from the" PUBLIC PAGE, "triaged it"
//     HIGH, "accepted it", "moved it to" EN ROUTE, "closed it" COMPLETED), marks client-visible
//     entries, names the urgency on the NEWEST triage only, and the composer's switch decides
//     `toClient`, default off; the composer sends on ⌘/Ctrl+Enter alone, tells a failed send
//     through the toast, and never disables the box (read-only + busy, focus kept);
//   - the rail names the lead and the crew size under the status word (the thread's crew
//     line); the keys wait while a dialog is up, and Esc closes the cheatsheet before it
//     means "back";
//   - the words rendered are the registry's (`requestWord`), never the raw enum.

const NOW = Date.parse('2026-09-20T12:00:00.000Z');
const MIN = 60_000;
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

const BOARD_PERMS = [
    'request:triage', 'request:dispatch', 'request:accept', 'request:start', 'request:complete',
    'request:update', 'request:delete', 'request:manage_responders', 'request:view:feedback',
];
const CLIENT_PERMS = ['request:create', 'request:cancel', 'request:rate'];

const member = (id: number, name: string) => ({ id, name, avatarUrl: `/${id}.png`, rsiHandle: name.toLowerCase() });

const client = {
    id: 7, name: 'Cara Client', rsiHandle: 'cara', avatarUrl: '/c.png', reputation: 58,
    createdAt: '2026-03-04T00:00:00.000Z',
};

function req(over: Partial<HydratedServiceRequest> = {}): HydratedServiceRequest {
    return {
        id: 'SR-ABC123',
        clientId: 7,
        client: client as unknown as HydratedServiceRequest['client'],
        serviceType: 'Medical',
        location: 'Lorville',
        description: 'Help  me\n  please — two ships down.',
        status: ServiceRequestStatus.Submitted,
        urgency: UrgencyLevel.High,
        threatLevel: ThreatLevel.None,
        createdAt: at(-20 * MIN),
        updatedAt: at(-10 * MIN),
        rated: false,
        assignedMembers: [],
        assignedMemberIds: [],
        door: 'client_home',
        queuedReason: null,
        statusHistory: [{ status: ServiceRequestStatus.Submitted, updatedAt: at(-20 * MIN), clientVisible: true }],
        ...over,
    } as HydratedServiceRequest;
}

const h = vi.hoisted(() => ({
    permissions: [] as string[],
    currentUser: { id: 5, name: 'Pilot Five', avatarUrl: '/a.png', reputation: 12, permissions: [] as string[] } as Record<string, unknown>,
    rows: [] as unknown[],
    operations: [] as unknown[],
    updateRequestStatus: vi.fn(),
    addRequestNote: vi.fn(),
    addCrewNote: vi.fn(),
    addClientNote: vi.fn(),
    settleRequest: vi.fn(),
    attachOperation: vi.fn(),
    acceptRequest: vi.fn(),
    refuseRequest: vi.fn(),
    openSubject: vi.fn(),
    cancelRequest: vi.fn(),
    startMission: vi.fn(),
    deleteRequest: vi.fn(),
    viewOperationDetails: vi.fn(),
    viewDossier: vi.fn(),
    confirm: vi.fn(),
    addToast: vi.fn(),
    getServiceRequest: vi.fn(),
    getStateSubset: vi.fn(),
}));

const crew = vi.hoisted(() => ({
    rpcAction: vi.fn(async (_action: string, _payload: Record<string, unknown>): Promise<unknown> => ({})),
    refreshRequests: vi.fn(async () => undefined),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { ...h.currentUser, permissions: h.permissions },
        hasPermission: (p: string) => h.permissions.includes(p),
    }),
    useFormatDate: () => ({ prefs: {} }),
}));
vi.mock('../contexts/RequestsContext', () => ({
    useRequests: () => ({
        hydratedServiceRequests: h.rows,
        updateRequestStatus: h.updateRequestStatus,
        addRequestNote: h.addRequestNote,
        addCrewNote: h.addCrewNote,
        addClientNote: h.addClientNote,
        settleRequest: h.settleRequest,
        attachOperation: h.attachOperation,
        acceptRequest: h.acceptRequest,
        refuseRequest: h.refuseRequest,
        cancelRequest: h.cancelRequest,
        startMission: h.startMission,
        deleteRequest: h.deleteRequest,
    }),
}));
// The crew edited in place reads the requests slice, sends through rpcAction and reads again with refreshRequests; the
// roster names someone just added.
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: crew.rpcAction, refreshRequests: crew.refreshRequests, hydratedServiceRequests: h.rows }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [] }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: h.operations }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewOperationDetails: h.viewOperationDetails, viewDossier: h.viewDossier }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: h.confirm, addToast: h.addToast }) }));
// The detail reads the viewer's own spine rows for the ask card; no ask here.
vi.mock('../contexts/PersistentNotificationsContext', () => ({ usePersistentNotifications: () => ({ notifications: [], refresh: vi.fn() }) }));
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: h.getServiceRequest, getStateSubset: h.getStateSubset } }));

const ServiceRequestDetailView = (await import('../components/views/operations/ServiceRequestDetailView')).default;
const { readRequestForAddress } = await import('../components/views/operations/addressRead');

const modals = {
    onBack: vi.fn(),
    openCompleteModal: vi.fn(),
    openRateRequestModal: vi.fn(),
    openAddResponderModal: vi.fn(),
    openUpdateStatusModal: vi.fn(),
    openTriageModal: vi.fn(),
    openDispatchModal: vi.fn(),
};

// The subject chip's link gate is the app's (Intelligence's view gate); a test host sets it, as the kit preview does.
const GATE = { canOpen: true, open: (id: string) => h.openSubject(id) };
const renderDetail = (request: HydratedServiceRequest) => render(<ServiceRequestDetailView request={request} {...modals} />, {
    wrapper: ({ children }: { children: React.ReactNode }) => <SubjectChipGateContext value={GATE}>{children}</SubjectChipGateContext>,
});

const OUR_ORG = 'org-ours';
const asBoard = () => { h.permissions = [...BOARD_PERMS]; h.currentUser = { id: 5, name: 'Pilot Five', avatarUrl: '/a.png', reputation: 12, organizationId: OUR_ORG }; };
const asOwner = () => { h.permissions = [...CLIENT_PERMS]; h.currentUser = { id: 7, name: 'Cara Client', avatarUrl: '/c.png', reputation: 58, organizationId: OUR_ORG }; };
/** A member who filed their OWN request and also works the board (door logged_by_member, or a dispatcher with a ship down). */
const asBoardOwner = () => { h.permissions = [...BOARD_PERMS]; h.currentUser = { id: 7, name: 'Cara Client', avatarUrl: '/c.png', reputation: 58, organizationId: OUR_ORG }; };

/** An intel:view holder who works the board. */
const asIntelBoard = () => { asBoard(); h.permissions = [...BOARD_PERMS, 'intel:view']; };
/** The server's verdict for this viewer (lib/db/requestCaution.ts readRiskVerdict). */
const verdict = (over: Partial<Extract<RequestRiskVerdict, { state: 'checked' }>> = {}): RequestRiskVerdict => ({
    state: 'checked', subject: { id: '5ab1ec70-0000-4000-8000-000000000001', kind: 'person', handle: 'cara' },
    word: 'watch', confidence: 'single_source', records: 2, ...over,
});
/** The server's tally over the org's whole history with the client. */
const served = (over: Partial<ClientHistory> = {}): ClientHistory => ({ requests: 14, completed: 11, ratedYou: 4.6, hasHistory: true, ...over });
/** The value over its label — the canvas's cell — inside the client card. */
const countCell = (label: string) => within(screen.getByRole('region', { name: 'Client' })).getByText(label).previousElementSibling;

const precedes = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

/** The caution check's region. */
const railEl = () => screen.getByRole('region', { name: 'Caution check' });
/** The lg layout (jsdom has no matchMedia, so the narrow one is the default): the rail beside the record. */
const wideLayout = () => {
    Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: (query: string) => ({ matches: query === '(min-width: 1024px)', media: query, addEventListener: () => undefined, removeEventListener: () => undefined }),
    });
};

beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
    h.rows = [];
    h.operations = [];
    vi.clearAllMocks();
    asBoard();
    // Pending by default: a test that wants the fetched projection resolves it explicitly.
    h.getServiceRequest.mockReturnValue(new Promise(() => {}));
    // The rail's evidence (the peek read) is pending too unless a test answers it.
    h.getStateSubset.mockReturnValue(new Promise(() => {}));
    h.updateRequestStatus.mockResolvedValue(undefined);
    h.addRequestNote.mockResolvedValue(undefined);
    h.addCrewNote.mockResolvedValue(undefined);
    h.addClientNote.mockResolvedValue(undefined);
    h.settleRequest.mockResolvedValue(undefined);
    h.attachOperation.mockResolvedValue(undefined);
    h.confirm.mockResolvedValue(true);
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    // jsdom has no matchMedia: a test that drew the wide layout puts that back.
    Reflect.deleteProperty(window, 'matchMedia');
});

describe('the top line (3b) — a crumb, the title, the ref and the pickup chip; never a hero', () => {
    it('reads "Service requests › Medical · Lorville · " for a board viewer on the kit PageBar, its one h1, and the crumb goes back', () => {
        renderDetail(req());
        const bar = screen.getByTestId('request-bar');
        expect(bar).toHaveAttribute('data-page-bar');
        const crumb = within(bar).getByRole('button', { name: 'Service requests' });
        const title = screen.getByRole('heading', { level: 1 });
        expect(title).toHaveTextContent('Medical · Lorville');
        expect(bar).toContainElement(title);
        expect(document.querySelectorAll('h1')).toHaveLength(1);
        expect(within(bar).getByTestId('ref')).toHaveTextContent('REF-ABC123');
        expect(precedes(crumb, title)).toBe(true);
        fireEvent.click(crumb);
        expect(modals.onBack).toHaveBeenCalledTimes(1);
    });

    it('The crumbs bar sits on the gutter of the PageBody under it, so the crumbs line up with the record', () => {
        renderDetail(req());
        const sidesOf = (el: Element): string[] => el.className.split(/\s+/).filter((c) => /^(?:md:)?px-/.test(c));
        const body = document.querySelector('[data-page-body]') as HTMLElement;
        expect(sidesOf(screen.getByTestId('request-bar'))).toEqual(['px-4', 'md:px-8']);
        expect(sidesOf(screen.getByTestId('request-bar'))).toEqual(sidesOf(body));
    });

    it('reads "My requests" for the client', () => {
        asOwner();
        renderDetail(req());
        expect(screen.getByRole('button', { name: 'My requests' })).toBeInTheDocument();
    });

    // The chip is the substrate's pickup word — running until a crew accepts, stopped there
    // for good — on the top line, and again as the rail's short form.
    it('carries the pickup clock as a chip: "+6m over pickup" (risk) once past the target, "3h 40m left" inside it', () => {
        const { unmount } = renderDetail(req({ urgency: UrgencyLevel.Critical, createdAt: at(-66 * MIN) }));
        expect(screen.getByTestId('pickup-chip')).toHaveTextContent('+6m over pickup');
        expect(screen.getByTestId('pickup-short')).toHaveTextContent('+6m over');
        unmount();
        renderDetail(req());
        expect(screen.getByTestId('pickup-chip')).toHaveTextContent('3h 40m left');
    });

    it('has no pickup chip for a request stood down before anyone took it, and keeps it after acceptance', () => {
        const { unmount } = renderDetail(req({ status: ServiceRequestStatus.Refused, stoodDownReason: 'No', closedAt: at(-MIN) }));
        expect(screen.queryByTestId('pickup-chip')).toBeNull();
        unmount();
        // Accepted 6 minutes over the Critical target: the clock stopped there and says so.
        renderDetail(req({ urgency: UrgencyLevel.Critical, status: ServiceRequestStatus.Success, createdAt: at(-120 * MIN), acceptedAt: at(-54 * MIN), closedAt: at(-MIN) }));
        expect(screen.getByTestId('pickup-chip')).toHaveTextContent('+6m over pickup');
    });

    it('C copies the ref and says so', () => {
        renderDetail(req());
        fireEvent.keyDown(window, { key: 'c' });
        expect(h.addToast).toHaveBeenCalledWith('Copied', null, '', expect.objectContaining({ description: 'REF-ABC123 is on the clipboard.' }));
    });
});

describe('the caution check — the rail\'s RISK VERDICT, from the server\'s verdict alone', () => {
    const rail = () => screen.queryByRole('region', { name: 'Caution check' });

    it('is absent when the server sent no verdict (nothing on file this viewer may open): no rail, no line, no count', async () => {
        asIntelBoard();
        h.getServiceRequest.mockResolvedValue({ id: 'SR-ABC123', clientHistory: served() });
        renderDetail(req());
        await vi.waitFor(() => expect(h.getServiceRequest).toHaveBeenCalledWith('SR-ABC123'));
        await act(() => vi.advanceTimersByTimeAsync(1));
        expect(rail()).toBeNull();
        expect(screen.queryByRole('status')).toBeNull();
        expect(screen.queryByText(/Intelligence information/)).toBeNull();
        expect(screen.queryByText(/withheld|above your clearance/i)).toBeNull();
        // The status card keeps its Accept: nothing asked for a reason.
        expect(screen.getByRole('button', { name: 'Accept' })).toBeInTheDocument();
    });

    it('takes the row its address read a moment ago as its one read, a row with nothing on file too; the next open reads for itself', async () => {
        asIntelBoard();
        await readRequestForAddress(async () => req({ clientHistory: served(), riskVerdict: verdict() }), 'SR-ABC123');
        const first = renderDetail(req());
        await act(() => vi.advanceTimersByTimeAsync(1));
        expect(h.getServiceRequest).not.toHaveBeenCalled();
        expect(rail()).toHaveTextContent('Watch');
        first.unmount();

        await readRequestForAddress(async () => req({ clientHistory: served() }), 'SR-ABC123');
        const second = renderDetail(req());
        await act(() => vi.advanceTimersByTimeAsync(1));
        expect(h.getServiceRequest).not.toHaveBeenCalled();
        expect(rail()).toBeNull();
        second.unmount();

        renderDetail(req());
        expect(h.getServiceRequest).toHaveBeenCalledTimes(1);
    });

    it('says "On file as" and draws the verdict as the kit draws it (the subject chip: the handle and its threat word), in the rail from lg, with no lead sentence', () => {
        asIntelBoard();
        wideLayout();
        renderDetail(req({ riskVerdict: verdict() }));
        const r = rail() as HTMLElement;
        expect(r).toHaveTextContent('Risk verdict');
        expect(within(r).getByTestId('rail-on-file')).toHaveTextContent('On file as');
        // Quieter than v15 (vignette 02): no lead sentence, and a reason names no handle outside the classified panel.
        expect(r).not.toHaveTextContent('Intelligence information is available regarding the requestor.');
        expect(within(r).getByText('cara')).toBeInTheDocument();
        expect(r).toHaveTextContent('Watch');
        expect(r).toHaveTextContent('2 records');
        // In the request rail, never above the client card in the main column.
        expect(screen.getByRole('complementary', { name: 'Request rail' })).toContainElement(r);
        expect(screen.queryByRole('region', { name: 'Caution match' })).toBeNull();
    });

    it('below lg (the phone) the verdict sits under the client card and above the mission log, never below it', () => {
        asIntelBoard();
        renderDetail(req({ riskVerdict: verdict() }));
        const r = rail() as HTMLElement;
        const client = screen.getByRole('region', { name: 'Client' });
        const log = screen.getByRole('region', { name: 'Mission log' });
        expect(precedes(client, r) && precedes(r, log)).toBe(true);
        expect(screen.getByRole('complementary', { name: 'Request rail' })).not.toContainElement(r);
    });

    it('at WATCH or worse asks why before the rail\'s Accept: an empty reason is refused in words, a fill writes the box, Accept sends it', async () => {
        asIntelBoard();
        renderDetail(req({ riskVerdict: verdict({ word: 'hostile' }) }));
        const r = rail() as HTMLElement;
        // The rail owns the acceptance: the status card's Accept steps aside, so there is ONE accept on the page, in 12d's words.
        expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
        expect(screen.getAllByRole('button', { name: 'Accept and assign' })).toHaveLength(1);
        expect(r).toHaveTextContent('Required');
        fireEvent.click(within(r).getByRole('button', { name: 'Accept and assign' }));
        expect(within(r).getByRole('alert')).toHaveTextContent('Give a reason first. It files with your decision.');
        expect(h.acceptRequest).not.toHaveBeenCalled();
        const fills = within(within(r).getByRole('group', { name: 'Fill the reason' })).getAllByRole('button');
        expect(fills).toHaveLength(3);
        fireEvent.click(fills[1]);
        const box = within(r).getByRole('textbox') as HTMLTextAreaElement;
        expect(box.value).toBe(fills[1].textContent);
        expect(within(r).queryByRole('alert')).toBeNull();
        fireEvent.change(box, { target: { value: '  Paid up front, two birds on standby.  ' } });
        fireEvent.click(within(r).getByRole('button', { name: 'Accept and assign' }));
        await vi.waitFor(() => expect(h.acceptRequest).toHaveBeenCalledWith('SR-ABC123', 5, 'Paid up front, two birds on standby.'));
    });

    it('Decline in the rail needs the reason too, then asks the client\'s words with Refused alone, and sends both', async () => {
        asIntelBoard();
        renderDetail(req({ riskVerdict: verdict({ word: 'caution' }) }));
        const r = rail() as HTMLElement;
        fireEvent.click(within(r).getByRole('button', { name: 'Decline and log why' }));
        expect(within(r).getByRole('alert')).toBeInTheDocument();
        expect(document.querySelector('dialog')).toBeNull();
        fireEvent.change(within(r).getByRole('textbox'), { target: { value: 'Three refusals trace to this handle.' } });
        fireEvent.click(within(r).getByRole('button', { name: 'Decline and log why' }));
        const dialog = document.querySelector('dialog');
        if (!dialog) throw new Error('no dialog');
        expect(within(dialog).getAllByRole('option').map((o) => (o as HTMLOptionElement).value)).toEqual([ServiceRequestStatus.Refused]);
        fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: 'We cannot take this one tonight.' } });
        const form = dialog.querySelector('form');
        if (!form) throw new Error('no form');
        fireEvent.submit(form);
        await vi.waitFor(() => expect(h.refuseRequest).toHaveBeenCalledWith('SR-ABC123', 'We cannot take this one tonight.', 'Three refusals trace to this handle.'));
    });

    it('hides the acts the viewer may not take (never greyed): no accept or refuse, no reason box', () => {
        h.permissions = ['request:view:feedback', 'intel:view'];
        renderDetail(req({ riskVerdict: verdict({ word: 'hostile' }) }));
        const r = rail() as HTMLElement;
        expect(within(r).getByTestId('rail-on-file')).toBeInTheDocument();
        expect(within(r).queryByRole('textbox')).toBeNull();
        expect(within(r).queryByRole('button', { name: /Accept|Decline/ })).toBeNull();
    });

    it('below WATCH the rail shows the verdict and asks nothing; the status card keeps its Accept', () => {
        asIntelBoard();
        renderDetail(req({ riskVerdict: verdict({ word: 'unknown', confidence: null }) }));
        const r = rail() as HTMLElement;
        expect(r).toHaveTextContent('Unknown');
        expect(within(r).queryByRole('textbox')).toBeNull();
        expect(within(r).queryByRole('button', { name: /^Accept/ })).toBeNull();
        expect(screen.getByRole('button', { name: 'Accept' })).toBeInTheDocument();
    });

    it('a check that did not run reads "Caution check did not run." in one status line, never a verdict', async () => {
        asIntelBoard();
        const { unmount } = renderDetail(req({ riskVerdict: { state: 'not_checked' } }));
        expect(screen.getByRole('status')).toHaveTextContent('Caution check did not run.');
        expect(rail()).toBeNull();
        unmount();
        h.getServiceRequest.mockClear();
        // The read itself rejecting is the same line (and not asked again on this open).
        h.getServiceRequest.mockRejectedValue(new Error('offline'));
        renderDetail(req());
        expect(await screen.findByRole('status')).toHaveTextContent('Caution check did not run.');
        expect(rail()).toBeNull();
        expect(h.getServiceRequest).toHaveBeenCalledTimes(1);
    });

    it('the requester never sees it and never asks, whatever they hold', () => {
        asBoardOwner();
        h.permissions = [...BOARD_PERMS, 'intel:view'];
        h.getServiceRequest.mockRejectedValue(new Error('offline'));
        renderDetail(req({ riskVerdict: verdict({ word: 'hostile' }) }));
        expect(rail()).toBeNull();
        expect(screen.queryByRole('status')).toBeNull();
        expect(h.getServiceRequest).not.toHaveBeenCalled();
    });

    it('the requester by HANDLE (the server\'s isRequester: a walk-in or member request on their own handle) is never told a check did not run', async () => {
        asIntelBoard();
        h.currentUser = { ...h.currentUser, rsiHandle: 'Vex' };
        h.getServiceRequest.mockRejectedValue(new Error('offline'));
        // A walk-in on their handle: the board still reads the client's history (so the read runs, and rejects).
        const walkIn = renderDetail(req({ clientId: null, client: null, unregisteredClientRsiHandle: ' vex ' } as unknown as Partial<HydratedServiceRequest>));
        await act(() => vi.advanceTimersByTimeAsync(1));
        expect(h.getServiceRequest).toHaveBeenCalledTimes(1);
        expect(screen.queryByTestId('caution-unchecked')).toBeNull();
        expect(rail()).toBeNull();
        walkIn.unmount();
        // A member's request whose handle is theirs, even from a row that carries a verdict.
        renderDetail(req({ clientId: 9, client: { ...client, id: 9, rsiHandle: 'vex' } as unknown as HydratedServiceRequest['client'], riskVerdict: verdict({ word: 'hostile' }) }));
        await act(() => vi.advanceTimersByTimeAsync(1));
        expect(screen.queryByTestId('caution-unchecked')).toBeNull();
        expect(rail()).toBeNull();
    });

    it('a viewer without intel:view gets no rail and no line, even from a row that carries a verdict', async () => {
        h.getServiceRequest.mockRejectedValue(new Error('offline'));
        renderDetail(req({ riskVerdict: verdict({ word: 'hostile' }), clientHistory: served() }));
        await act(() => vi.advanceTimersByTimeAsync(1));
        expect(rail()).toBeNull();
        expect(screen.queryByRole('status')).toBeNull();
        expect(h.getServiceRequest).not.toHaveBeenCalled();
    });
});

describe('the rail to 12d — the verdict body under the lead line, from the server\'s verdict and the peek read', () => {
    const SUBJECT = '5ab1ec70-0000-4000-8000-000000000001';
    /** What this reader clears on the client's subject. */
    const peek = (over: Record<string, unknown> = {}) => ({
        intelPeek: {
            subject: { id: SUBJECT, kind: 'person', handle: 'cara' }, word: 'watch', confidence: 'single_source', records: 2,
            lastAt: at(-26 * 60 * MIN), advisory: null,
            latest: [
                { id: 'r1', kind: 'report', summary: 'Argued the price at the wreck and left without paying.', at: at(-8 * 24 * 60 * MIN), state: 'accepted', by: 'Jor Hemwick' },
                { id: 'r2', kind: 'encounter', summary: 'Seen at Grim Hex with Marrow_Vex.', at: at(-3 * 24 * 60 * MIN), state: 'unverified', by: null },
            ],
            ...over,
        },
    });

    it('draws 12d: the word-toned head, the summary, the evidence the peek reads, the advisory line and the foot', async () => {
        asIntelBoard();
        h.getStateSubset.mockResolvedValue(peek());
        renderDetail(req({ riskVerdict: verdict() }));
        const evidence = await screen.findByTestId('rail-evidence');
        expect(h.getStateSubset).toHaveBeenCalledWith(`intel_peek&id=${SUBJECT}`);
        expect(screen.getByTestId('rail-verdict-head')).toHaveTextContent('Risk verdict · Proceed with care');
        expect(screen.getByTestId('rail-verdict-summary')).toHaveTextContent('Two records on this handle. One source so far.');
        // Each row says who it is from (where the reader's dossier names them) and its state after its age, so an
        // unverified sighting never reads like an accepted report (12d).
        expect(evidence).toHaveTextContent('“Argued the price at the wreck and left without paying.” · Report · Jor Hemwick · 8d ago · accepted');
        expect(evidence).toHaveTextContent('“Seen at Grim Hex with Marrow_Vex.” · Sighting · 3d ago · unverified, awaiting an officer');
        const none = screen.getByTestId('rail-advisory-line');
        expect(none).toHaveTextContent('No open advisory you can read.');
        // Said quietly as the reader's, never a green tick (vignette 02: the tick goes).
        expect(railEl().querySelector('.fa-circle-check')).toBeNull();
        expect(none.closest('[data-advisory-leads]')).toBeNull();
        expect(screen.getByTestId('rail-verdict-foot')).toHaveTextContent('Watch · Single source · Last contact 1d');
        // Tinted from WATCH; the tape is HOSTILE's alone.
        expect(screen.getByTestId('rail-verdict')).toHaveAttribute('data-tinted');
        expect(railEl().querySelector('[data-rail-tape]')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Open the dossier ›' }));
        expect(h.openSubject).toHaveBeenCalledWith(SUBJECT);
    });

    it('at HOSTILE: the hazard tape, "High risk", and the advisory line says what to do under its severity', async () => {
        asIntelBoard();
        h.getStateSubset.mockResolvedValue(peek({ word: 'hostile', confidence: 'confirmed', advisory: { severity: 'extreme', instruction: 'Do not engage single-ship.' } }));
        renderDetail(req({ riskVerdict: verdict({ word: 'hostile', confidence: 'confirmed' }) }));
        expect(railEl().querySelector('[data-rail-tape]')).not.toBeNull();
        expect(screen.getByTestId('rail-verdict-head')).toHaveTextContent('Risk verdict · High risk');
        // What to do leads: the advisory in its own words and its severity, before the evidence (vignette 02).
        const lead = await screen.findByTestId('rail-advisory-line');
        expect(lead).toHaveAttribute('data-advisory-leads');
        expect(lead).toHaveTextContent('What to do');
        expect(lead).toHaveTextContent('Do not engage single-ship.');
        expect(lead).toHaveTextContent('Advisory · Extreme');
        expect(lead.compareDocumentPosition(screen.getByTestId('rail-evidence')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('on the phone (below lg) the same caution, under the client card: the advisory leads, the decision last, the reason names no handle', async () => {
        asIntelBoard();
        h.getStateSubset.mockResolvedValue(peek({ word: 'caution', advisory: { severity: 'high', instruction: 'Travel in pairs near Yela.' } }));
        renderDetail(req({ riskVerdict: verdict({ word: 'caution' }) }));
        const r = railEl() as HTMLElement;
        expect(screen.getByRole('complementary', { name: 'Request rail' })).not.toContainElement(r);
        const lead = await within(r).findByTestId('rail-advisory-line');
        expect(lead).toHaveTextContent('Travel in pairs near Yela.');
        expect(lead).toHaveTextContent('Advisory · High');
        const files = within(r).getByTestId('rail-files-on');
        expect(files).toHaveTextContent('Your reason files on the client\'s file, with your name.');
        expect(files).not.toHaveTextContent('cara');
        // The decision comes last: the reason box and its acts after the advisory.
        expect(lead.compareDocumentPosition(within(r).getByRole('textbox')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('below WATCH: no tape and no tint, and a withheld confidence is left out of the summary and the foot (never "Not checked")', async () => {
        asIntelBoard();
        h.getStateSubset.mockResolvedValue(peek({ word: 'unknown', confidence: null }));
        renderDetail(req({ riskVerdict: verdict({ word: 'unknown', confidence: null }) }));
        await screen.findByTestId('rail-evidence');
        expect(railEl().querySelector('[data-rail-tape]')).toBeNull();
        expect(screen.getByTestId('rail-verdict')).not.toHaveAttribute('data-tinted');
        expect(screen.getByTestId('rail-verdict-summary')).toHaveTextContent(/^Two records on this handle\.$/);
        expect(screen.getByTestId('rail-verdict-foot')).toHaveTextContent(/^Unknown · Last contact 1d$/);
    });

    it('a peek that fails says so with Try again, never a confident "no advisory"; Try again reads it again', async () => {
        asIntelBoard();
        h.getStateSubset.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(peek());
        renderDetail(req({ riskVerdict: verdict() }));
        const failed = await screen.findByTestId('rail-evidence-failed');
        expect(failed).toHaveTextContent('Couldn\'t read what is on file.');
        expect(screen.queryByTestId('rail-advisory-line')).toBeNull();
        // The foot says no last contact it was never told.
        expect(screen.getByTestId('rail-verdict-foot')).toHaveTextContent(/^Watch · Single source$/);
        fireEvent.click(within(failed).getByRole('button', { name: 'Try again' }));
        expect(await screen.findByTestId('rail-evidence')).toBeInTheDocument();
        expect(h.getStateSubset).toHaveBeenCalledTimes(2);
    });

    it('"Open the dossier" is drawn only where the viewer may open the file', () => {
        asIntelBoard();
        render(<ServiceRequestDetailView request={req({ riskVerdict: verdict() })} {...modals} />, {
            wrapper: ({ children }: { children: React.ReactNode }) => <SubjectChipGateContext value={{ canOpen: false, open: h.openSubject }}>{children}</SubjectChipGateContext>,
        });
        expect(railEl()).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Open the dossier ›' })).toBeNull();
    });
});

describe('the client card — the readout, the track, and the counts: the server\'s history, the loaded rows until it lands', () => {
    // The detail read is pending here (the default mock), so what is printed is the interim:
    // the rows this board holds for the client.
    it('shows the readout with the score once this client has history here, the track, and the counts', () => {
        h.rows = [
            req(),
            req({ id: 'SR-OLD001', status: ServiceRequestStatus.Success, clientRating: 5, rated: true }),
            req({ id: 'SR-OLD002', status: ServiceRequestStatus.Cancelled, stoodDownReason: 'weather' }),
            req({ id: 'SR-OLD003', status: ServiceRequestStatus.Failed, clientRating: 4, rated: true }),
            req({ id: 'SR-OTHER1', clientId: 9, client: { ...client, id: 9, rsiHandle: 'other' } as unknown as HydratedServiceRequest['client'], status: ServiceRequestStatus.Success }),
        ];
        renderDetail(req());
        const card = screen.getByRole('region', { name: 'Client' });
        expect(within(card).getByRole('heading', { name: 'Client' })).toBeInTheDocument();
        expect(card).toHaveTextContent('YOUR HISTORY WITH THEM');
        expect(card).not.toHaveTextContent('NOT A PLATFORM SCORE');
        expect(card).toHaveTextContent('@cara');
        expect(card).toHaveTextContent('CLIENT SINCE March 2026');
        const band = within(card).getByTestId('reputation-band');
        expect(band).toHaveTextContent('REPUTATION · WITH THIS ORG');
        expect(band).toHaveTextContent('58 / 100 · NEUTRAL');
        // The same track the client's own card draws: a meter at the score, the three words under it.
        const meter = within(band).getByRole('meter', { name: 'Reputation' });
        expect(meter).toHaveAttribute('aria-valuenow', '58');
        expect(within(band).getByTestId('reputation-marker')).toHaveStyle({ left: '58%' });
        expect(band).toHaveTextContent('POOR');
        expect(band).toHaveTextContent('NEUTRAL');
        expect(band).toHaveTextContent('TRUSTED');
        // The counts: the value sits over its label (the canvas's cell), so the value precedes.
        const cell = (label: string) => within(card).getByText(label).previousElementSibling;
        expect(cell('REQUESTS')).toHaveTextContent('4');
        expect(cell('COMPLETED')).toHaveTextContent('2');
        expect(cell('RATED YOU')).toHaveTextContent('4.5');
        expect(card).not.toHaveTextContent(/VIP/);
        // NO-SHOWS and OWED are the canvas's other two cells; nothing records them, so they are absent — not zero.
        expect(card).not.toHaveTextContent(/no-show|owed|stood down/i);
        // The footer is Kestrel's one line, possessive apostrophe added.
        expect(card).toHaveTextContent('Displays this client’s history with this organisation alone.');
        expect(card).not.toHaveTextContent(/own history with the client|The client sees the same number|requests loaded on this board/);
        expect(card).not.toHaveTextContent(/with the handle|attributable|on the same scale/);
        expect(screen.queryByText('Reputation')).toBeNull();
    });

    it('reads NEW with a dash and no marker until another request of theirs has closed here', () => {
        h.rows = [req(), req({ id: 'SR-OPEN01', status: ServiceRequestStatus.Triaged })];
        renderDetail(req());
        const card = screen.getByRole('region', { name: 'Client' });
        const band = within(card).getByTestId('reputation-band');
        expect(band).toHaveTextContent('No score yet · NEW');
        expect(within(band).queryByTestId('reputation-marker')).toBeNull();
        expect(within(card).getByText('RATED YOU').previousElementSibling).toHaveTextContent('·');
    });

    // The footer says "this client's history with this organisation" — so the counts are
    // the server's tally over EVERY request the org holds for them (`clientHistory`),
    // never the newest-200 window this board loaded. When the row carries it, it wins over
    // whatever the window says; the window is only the interim.
    it('prints the server\'s clientHistory over the window\'s rows: the window says 2 · 1 · 5.0, the server 14 · 11 · 4.6', () => {
        // The patch lands in the slice (the view reads the live row over its prop), beside a
        // closed, rated request of theirs the window also holds.
        h.rows = [req({ clientHistory: served() }), req({ id: 'SR-OLD001', status: ServiceRequestStatus.Success, clientRating: 5, rated: true })];
        renderDetail(req());
        expect(countCell('REQUESTS')).toHaveTextContent('14');
        expect(countCell('COMPLETED')).toHaveTextContent('11');
        expect(countCell('RATED YOU')).toHaveTextContent('4.6');
        expect(within(screen.getByRole('region', { name: 'Client' })).getByTestId('reputation-band')).toHaveTextContent('58 / 100 · NEUTRAL');
        // The row carried the history this viewer wants: nothing to ask the server for.
        expect(h.getServiceRequest).not.toHaveBeenCalled();
        // The footer's claim is now the server's to make, unchanged in its words.
        expect(screen.getByRole('region', { name: 'Client' })).toHaveTextContent('Displays this client’s history with this organisation alone.');
    });

    // The interim, then the answer: a returning client whose older requests fell out of the
    // window reads NEW · 1 · 0 · — from the rows on this board, and the server's read — the
    // same one that carries the caution match — replaces every one of those with the truth.
    it('shows the window\'s counts and NEW until the detail read lands, then the server\'s counts and the band', async () => {
        let settle: (row: unknown) => void = () => {};
        h.getServiceRequest.mockReturnValue(new Promise((resolve) => { settle = resolve; }));
        h.rows = [req()];
        renderDetail(req());
        expect(countCell('REQUESTS')).toHaveTextContent('1');
        expect(countCell('COMPLETED')).toHaveTextContent('0');
        expect(countCell('RATED YOU')).toHaveTextContent('·');
        expect(screen.getByTestId('reputation-band')).toHaveTextContent('No score yet · NEW');
        await act(async () => { settle({ id: 'SR-ABC123', clientHistory: served() }); });
        expect(countCell('REQUESTS')).toHaveTextContent('14');
        expect(countCell('COMPLETED')).toHaveTextContent('11');
        expect(countCell('RATED YOU')).toHaveTextContent('4.6');
        expect(screen.getByTestId('reputation-band')).toHaveTextContent('58 / 100 · NEUTRAL');
        expect(screen.getByTestId('reputation-marker')).toHaveStyle({ left: '58%' });
        expect(h.getServiceRequest).toHaveBeenCalledTimes(1);
    });

    it('prints the mean to one decimal and a dash when the client has rated nothing, from the server\'s numbers', async () => {
        h.getServiceRequest.mockResolvedValue({ id: 'SR-ABC123', clientHistory: served({ ratedYou: 5 }) });
        const { unmount } = renderDetail(req());
        await waitFor(() => expect(countCell('RATED YOU')).toHaveTextContent('5.0'));
        unmount();
        h.getServiceRequest.mockResolvedValue({ id: 'SR-ABC123', clientHistory: served({ ratedYou: null, completed: 0 }) });
        renderDetail(req());
        await waitFor(() => expect(countCell('REQUESTS')).toHaveTextContent('14'));
        expect(countCell('RATED YOU')).toHaveTextContent('·');
        expect(countCell('COMPLETED')).toHaveTextContent('0');
    });

    // One read serves both projections (the history, and the caution check for an intel:view
    // holder): the row lacking EITHER key asks once; a row that arrives with both never asks.
    it('reads the detail once when the row lacks either key, and not at all when it carries both', async () => {
        asIntelBoard();
        h.getServiceRequest.mockResolvedValue({ id: 'SR-ABC123', riskVerdict: verdict({ word: 'unknown' }), clientHistory: served() });
        // The verdict on the row, no history: asked once, and the history lands from the read.
        const r1 = renderDetail(req({ riskVerdict: verdict() }));
        await waitFor(() => expect(countCell('REQUESTS')).toHaveTextContent('14'));
        expect(h.getServiceRequest).toHaveBeenCalledTimes(1);
        // The row's own verdict still wins over the read's.
        expect(screen.getByRole('region', { name: 'Caution check' })).toHaveTextContent('Watch');
        r1.unmount();
        vi.clearAllMocks();
        h.getServiceRequest.mockResolvedValue({ id: 'SR-ABC123', riskVerdict: verdict(), clientHistory: served({ requests: 99 }) });
        // History on the row, no verdict: asked once, the verdict lands from the read, the row's history still wins.
        const r2 = renderDetail(req({ clientHistory: served() }));
        await screen.findByRole('region', { name: 'Caution check' });
        expect(h.getServiceRequest).toHaveBeenCalledTimes(1);
        expect(countCell('REQUESTS')).toHaveTextContent('14');
        r2.unmount();
        vi.clearAllMocks();
        h.getServiceRequest.mockResolvedValue({ id: 'SR-ABC123', riskVerdict: verdict(), clientHistory: served() });
        // Both on the row: never asked.
        renderDetail(req({ riskVerdict: verdict(), clientHistory: served() }));
        await act(() => vi.advanceTimersByTimeAsync(1));
        expect(h.getServiceRequest).not.toHaveBeenCalled();
        expect(countCell('REQUESTS')).toHaveTextContent('14');
    });

    it('holds the read\'s history once it landed: a patch in the slice that brings the keys wins, and the list refresh that drops them again does not re-ask', async () => {
        h.getServiceRequest.mockResolvedValue({ id: 'SR-ABC123', clientHistory: served() });
        h.rows = [req()];
        const { rerender } = renderDetail(req());
        await waitFor(() => expect(countCell('REQUESTS')).toHaveTextContent('14'));
        // A realtime patch: the slice's live row now carries both keys, fresher than the held read.
        h.rows = [req({ clientHistory: served({ requests: 15, completed: 12 }) })];
        rerender(<ServiceRequestDetailView request={req()} {...modals} />);
        expect(countCell('REQUESTS')).toHaveTextContent('15');
        expect(countCell('COMPLETED')).toHaveTextContent('12');
        // The next list refresh lands the row bare again: the held read stands, and the server is not asked twice.
        h.rows = [req()];
        rerender(<ServiceRequestDetailView request={req()} {...modals} />);
        expect(countCell('REQUESTS')).toHaveTextContent('14');
        expect(h.getServiceRequest).toHaveBeenCalledTimes(1);
    });

    it('keeps the window\'s counts when the read fails — an interim that stands, not a blank card', async () => {
        h.getServiceRequest.mockRejectedValue(new Error('offline'));
        h.rows = [req(), req({ id: 'SR-OLD001', status: ServiceRequestStatus.Success, clientRating: 4, rated: true })];
        renderDetail(req());
        await vi.waitFor(() => expect(h.getServiceRequest).toHaveBeenCalledTimes(1));
        await act(() => vi.advanceTimersByTimeAsync(1));
        expect(countCell('REQUESTS')).toHaveTextContent('2');
        expect(countCell('COMPLETED')).toHaveTextContent('1');
        expect(countCell('RATED YOU')).toHaveTextContent('4.0');
        expect(screen.getByTestId('reputation-band')).toHaveTextContent('58 / 100 · NEUTRAL');
    });

    // The owner is unchanged: no detail read on their behalf (the server would not project a
    // history for them anyway), so their counts are the rows this board holds — their own.
    it('gives the owner the loaded rows\' counts and never reads the detail for them', async () => {
        asOwner();
        h.getServiceRequest.mockResolvedValue({ id: 'SR-ABC123', clientHistory: served() });
        h.rows = [req(), req({ id: 'SR-OLD001', status: ServiceRequestStatus.Success, clientRating: 3, rated: true })];
        renderDetail(req());
        await act(() => vi.advanceTimersByTimeAsync(1));
        expect(h.getServiceRequest).not.toHaveBeenCalled();
        expect(countCell('REQUESTS')).toHaveTextContent('2');
        expect(countCell('COMPLETED')).toHaveTextContent('1');
        expect(countCell('RATED YOU')).toHaveTextContent('3.0');
        expect(screen.queryByTestId('reputation-band')).toBeNull();
        expect(screen.queryByRole('status')).toBeNull();
    });

    // The band is the ORG's read of the client; the queue hides it for the owner and so
    // does the card — whatever perms the owner holds.
    it.each([['a client', asOwner], ['a board viewer who filed it', asBoardOwner]])('hides the readout, the track and the explainer from the owner (%s)', (_label, as) => {
        as();
        h.rows = [req(), req({ id: 'SR-OLD001', status: ServiceRequestStatus.Success })];
        renderDetail(req());
        const card = screen.getByRole('region', { name: 'Client' });
        expect(within(card).queryByTestId('reputation-band')).toBeNull();
        expect(within(card).queryByRole('meter')).toBeNull();
        expect(card).not.toHaveTextContent(/YOUR HISTORY WITH THEM|history with this organisation|The client sees the same number/);
        expect(card).toHaveTextContent('@cara');
    });

    // Fold 3: the server sends a client's score only for a filer on the Client role. A member who
    // filed arrives with none, and the board gets no band, ring or trailer — not a POOR reading
    // made up from nothing.
    it('a client with no score on the wire (a member who filed) gets no band, no meter and no "your history with them"', () => {
        asBoard();
        const { reputation: _r, ...teammate } = client;
        void _r;
        const filed = req({ client: teammate as unknown as HydratedServiceRequest['client'] });
        h.rows = [filed, req({ id: 'SR-OLD001', status: ServiceRequestStatus.Success, client: teammate as unknown as HydratedServiceRequest['client'] })];
        renderDetail(filed);
        const card = screen.getByRole('region', { name: 'Client' });
        expect(card, 'vacuity: the client card rendered').toHaveTextContent('@cara');
        expect(within(card).queryByTestId('reputation-band')).toBeNull();
        expect(within(card).queryByRole('meter')).toBeNull();
        expect(card).not.toHaveTextContent('YOUR HISTORY WITH THEM');
        expect(card).not.toHaveTextContent(/POOR|NEUTRAL|TRUSTED/);
    });

    // Fold 3 review: the queue and the card say the same thing about a deleted account.
    it('a deleted account reads "Deleted User", never the handle typed when the request was logged', () => {
        asBoard();
        const gone = { ...client, name: 'Deleted User', rsiHandle: '' } as unknown as HydratedServiceRequest['client'];
        const filed = req({ client: gone, unregisteredClientRsiHandle: 'vex' });
        h.rows = [filed];
        renderDetail(filed);
        const card = screen.getByRole('region', { name: 'Client' });
        expect(card).toHaveTextContent('Deleted User');
        expect(card).not.toHaveTextContent('@vex');
    });
});

describe('facts and the ladder', () => {
    it('is the five-cell strip: LOCATION · URGENCY · ARRIVED BY · FILED · LAST MOVEMENT, with no FACTS eyebrow and no PICKUP row', () => {
        renderDetail(req());
        const facts = screen.getByRole('region', { name: 'Facts' });
        const labels = within(facts).getAllByText(/^(LOCATION|URGENCY|ARRIVED BY|FILED|LAST MOVEMENT|THREAT|PICKUP|FACTS)$/).map((el) => el.textContent);
        expect(labels).toEqual(['LOCATION', 'URGENCY', 'ARRIVED BY', 'FILED', 'LAST MOVEMENT']);
        expect(within(facts).getByText('LOCATION').nextElementSibling).toHaveTextContent('Lorville');
        expect(within(facts).getByText('URGENCY').nextElementSibling).toHaveTextContent('High');
        expect(within(facts).getByText('FILED').nextElementSibling).toHaveTextContent('20m ago');
    });

    it('adds a THREAT cell only when the row carries a threat', () => {
        renderDetail(req({ threatLevel: ThreatLevel.PVP }));
        const facts = screen.getByRole('region', { name: 'Facts' });
        expect(within(facts).getByText('THREAT').nextElementSibling).toHaveTextContent('PVP');
    });

    // A note is filed at the row's CURRENT status (addRequestNote), so the newest history row
    // is not always a movement: LAST MOVEMENT is the newest row whose status differs from the
    // one before it — the acceptance, not the note somebody wrote two minutes ago.
    it('LAST MOVEMENT is the newest movement, never a note filed after it', () => {
        renderDetail(req({
            status: ServiceRequestStatus.Accepted, acceptedAt: at(-12 * MIN), updatedAt: at(-2 * MIN),
            statusHistory: [
                { status: ServiceRequestStatus.Submitted, updatedAt: at(-20 * MIN), clientVisible: true },
                { status: ServiceRequestStatus.Accepted, updatedAt: at(-12 * MIN), clientVisible: true, updatedBy: member(9, 'Mira Sovik') as never },
                { status: ServiceRequestStatus.Accepted, updatedAt: at(-2 * MIN), note: 'Fuelling now.', clientVisible: false, updatedBy: member(5, 'Pilot Five') as never },
            ],
        }));
        const facts = screen.getByRole('region', { name: 'Facts' });
        expect(within(facts).getByText('LAST MOVEMENT').nextElementSibling).toHaveTextContent(/\b12m ago/);
        expect(within(facts).getByText('LAST MOVEMENT').nextElementSibling).not.toHaveTextContent(/\b2m ago/);
    });

    it('names the door under ARRIVED BY and a dash for a row older than the door', () => {
        const { unmount } = renderDetail(req({ door: 'logged_by_member' }));
        expect(screen.getByTestId('arrived-by')).toHaveTextContent('Logged by a member');
        unmount();
        renderDetail(req({ door: null }));
        expect(screen.getByTestId('arrived-by')).toHaveTextContent('·');
    });

    it('lights the ladder up to the stop the status reaches', () => {
        renderDetail(req({ status: ServiceRequestStatus.InProgress, acceptedAt: at(-5 * MIN) }));
        const ladder = screen.getByRole('list', { name: 'Ladder' });
        const stops = within(ladder).getAllByRole('listitem');
        expect(stops.map((li) => li.hasAttribute('data-lit'))).toEqual([true, true, true, false]);
        expect(stops[2]).toHaveAttribute('aria-current', 'step');
        expect(stops[2]).toHaveTextContent('EN ROUTE');
        expect(within(ladder).queryByText('QUEUED')).toBeNull();
    });

    // The bars are one token set with the client's thread strip: passed ok, the current one
    // the accent (recorded — the canvas paints it in the status hue), the rest unlit on
    // `bg-line`, never the stronger hairline. And EN ROUTE breathes: the status dot pulses
    // while a crew is moving, the way the thread's COMING does, and on no other word.
    it('paints passed · current · unlit as ok · accent · line, and pulses the status dot on EN ROUTE only', () => {
        const { unmount } = renderDetail(req({ status: ServiceRequestStatus.InProgress, acceptedAt: at(-5 * MIN) }));
        const bars = within(screen.getByRole('list', { name: 'Ladder' })).getAllByTestId('ladder-bar');
        expect(bars[0]).toHaveClass('bg-ok');
        expect(bars[2]).toHaveClass('bg-accent');
        expect(bars[3]).toHaveClass('bg-line');
        expect(bars[3]).not.toHaveClass('bg-line-strong');
        const status = screen.getByRole('region', { name: 'Status' });
        expect(within(status).getByText('En route').closest('[data-status]')?.className).toMatch(/animate-pulse-live/);
        unmount();
        renderDetail(req({ status: ServiceRequestStatus.Accepted, acceptedAt: at(-5 * MIN) }));
        const accepted = within(screen.getByRole('region', { name: 'Status' })).getByText('Accepted').closest('[data-status]');
        expect(accepted?.className ?? '').not.toMatch(/animate-pulse-live/);
    });

    // A lit stop means the row WAS there: a stand-down from FILED lights FILED and CLOSED
    // only — never EN ROUTE, which would say a crew moved when none did.
    it('lights only the stops the row passed: refused at filing ⇒ FILED · CLOSED; aborted once accepted ⇒ FILED · TRIAGED · CLOSED', () => {
        const { unmount } = renderDetail(req({ status: ServiceRequestStatus.Refused, stoodDownReason: 'Out of range', closedAt: at(-MIN) }));
        let stops = within(screen.getByRole('list', { name: 'Ladder' })).getAllByRole('listitem');
        expect(stops.map((li) => li.hasAttribute('data-lit'))).toEqual([true, false, false, true]);
        expect(stops[3]).toHaveAttribute('aria-current', 'step');
        unmount();
        renderDetail(req({ status: ServiceRequestStatus.Aborted, stoodDownReason: 'Hostiles', acceptedAt: at(-5 * MIN), closedAt: at(-MIN) }));
        stops = within(screen.getByRole('list', { name: 'Ladder' })).getAllByRole('listitem');
        expect(stops.map((li) => li.hasAttribute('data-lit'))).toEqual([true, true, false, true]);
    });

    it('shows QUEUED under FILED with the reason line while the row carries a queued reason', () => {
        renderDetail(req({ queuedReason: 'no_units' }));
        const ladder = screen.getByRole('list', { name: 'Ladder' });
        const filed = within(ladder).getAllByRole('listitem')[0];
        expect(filed).toHaveAttribute('aria-current', 'step');
        expect(within(filed).getByText('QUEUED')).toBeInTheDocument();
        expect(screen.getByTestId('queued-reason')).toHaveTextContent('Queued · no units were on duty when this arrived');
        // The chips wear the registered word, never the raw enum.
        expect(screen.getAllByText('Queued').length).toBeGreaterThan(0);
        expect(screen.queryByText('SUBMITTED')).toBeNull();
        expect(screen.queryByText('Submitted')).toBeNull();
    });

    it('prints the stood-down reason once the request is stood down', () => {
        renderDetail(req({ status: ServiceRequestStatus.Refused, stoodDownReason: 'Outside our range tonight.', closedAt: at(-1 * MIN) }));
        expect(screen.getByTestId('stood-down-reason')).toHaveTextContent('Outside our range tonight.');
        expect(screen.getAllByText('Stood down').length).toBeGreaterThan(0);
    });

    it('prints what the client said verbatim, whitespace kept, under VERBATIM — no caveat tag (Kestrel, 2026-09-20)', () => {
        renderDetail(req({ secondaryClientHandles: ['rook'] }));
        const said = screen.getByRole('region', { name: 'What the client said' });
        expect(screen.getByTestId('verbatim').textContent).toBe('Help  me\n  please — two ships down.');
        expect(said).toHaveTextContent('VERBATIM');
        // Every 3b card opens on CardHead: its title is the org's accent (the card-header rule).
        expect(within(said).getByRole('heading', { name: 'What the client said' }).className).toMatch(/\btext-accent\b/);
        expect(said).not.toHaveTextContent(/NEVER EDITED|Stated at filing/);
        expect(said).toHaveTextContent('@rook');
    });
});

describe('stand down — never without a reason', () => {
    const openStandDown = () => {
        fireEvent.click(screen.getByRole('button', { name: 'Stand down' }));
        const dialog = document.querySelector('dialog');
        if (!dialog) throw new Error('no dialog');
        return dialog;
    };

    it('offers only the stand-down moves allowed from this status', () => {
        renderDetail(req({ status: ServiceRequestStatus.Accepted, acceptedAt: at(-5 * MIN) }));
        const dialog = openStandDown();
        const options = within(dialog).getAllByRole('option').map((o) => (o as HTMLOptionElement).value);
        expect(options).toEqual([ServiceRequestStatus.Cancelled, ServiceRequestStatus.Aborted]);
    });

    it('refuses to submit without a reason and writes nothing', () => {
        renderDetail(req());
        const dialog = openStandDown();
        const form = dialog.querySelector('form');
        if (!form) throw new Error('no form');
        fireEvent.submit(form);
        expect(h.updateRequestStatus).not.toHaveBeenCalled();
        expect(within(dialog).getByRole('alert')).toHaveTextContent('A stand-down needs a reason');
        fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: '   ' } });
        fireEvent.submit(form);
        expect(h.updateRequestStatus).not.toHaveBeenCalled();
    });

    it('submits the chosen outcome with the reason as the fifth argument', async () => {
        renderDetail(req());
        const dialog = openStandDown();
        fireEvent.change(within(dialog).getByLabelText('Outcome'), { target: { value: ServiceRequestStatus.Refused } });
        fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: '  Outside our range tonight. ' } });
        const form = dialog.querySelector('form');
        if (!form) throw new Error('no form');
        fireEvent.submit(form);
        await vi.waitFor(() => expect(h.updateRequestStatus).toHaveBeenCalledTimes(1));
        expect(h.updateRequestStatus).toHaveBeenCalledWith('SR-ABC123', ServiceRequestStatus.Refused, undefined, undefined, 'Outside our range tonight.');
    });

    it('is not offered to a member without request:update, nor on a closed request', () => {
        h.permissions = BOARD_PERMS.filter((p) => p !== 'request:update');
        const { unmount } = renderDetail(req());
        expect(screen.queryByRole('button', { name: 'Stand down' })).toBeNull();
        unmount();
        asBoard();
        renderDetail(req({ status: ServiceRequestStatus.Success }));
        expect(screen.queryByRole('button', { name: 'Stand down' })).toBeNull();
    });
});

describe('linked operation — a link, never a copy', () => {
    const ops = () => [
        { id: 'op-a', name: 'Convoy Alpha', status: OperationStatus.Active },
        { id: 'op-b', name: 'Old Sweep', status: OperationStatus.Concluded },
        { id: 'op-c', name: 'Drill Charlie', status: OperationStatus.Planning },
    ];

    it('offers only operations that are not Concluded and calls attachOperation', () => {
        h.operations = ops();
        renderDetail(req());
        const linked = screen.getByRole('region', { name: 'Link an operation' });
        // The canvas's explainer, on both shapes of the card.
        expect(linked).not.toHaveTextContent(/never becomes one|nothing is copied|one hull/);
        const select = screen.getByLabelText('Attach to operation');
        const offered = within(select).getAllByRole('option').map((o) => o.textContent);
        expect(offered).toEqual(['Choose an operation…', 'Convoy Alpha', 'Drill Charlie']);
        fireEvent.change(select, { target: { value: 'op-c' } });
        fireEvent.click(screen.getByRole('button', { name: 'Attach to operation' }));
        expect(h.attachOperation).toHaveBeenCalledWith('SR-ABC123', 'op-c');
    });

    // The operations slice also carries joint ops ANOTHER org hosts and invited us to; the
    // server refuses those as cross-org (a strict host-org assert), so the picker never
    // offers one. Our own joint op — the one we host and invited others to — is offered.
    it('never offers a joint operation another org hosts; offers the joint one we host', () => {
        h.operations = [
            ...ops(),
            { id: 'op-theirs', name: 'Redwing Convoy', status: OperationStatus.Active, isJoint: true, alliedOrgs: [{ organizationId: OUR_ORG, accepted: true }] },
            { id: 'op-ours-joint', name: 'Our Joint Sweep', status: OperationStatus.Active, isJoint: true, alliedOrgs: [{ organizationId: 'org-redwing', accepted: true }] },
        ];
        renderDetail(req());
        const offered = within(screen.getByLabelText('Attach to operation')).getAllByRole('option').map((o) => o.textContent);
        expect(offered).toEqual(['Choose an operation…', 'Convoy Alpha', 'Drill Charlie', 'Our Joint Sweep']);
    });

    it('shows the linked op by name from the operations slice and detaches with null', () => {
        h.operations = ops();
        renderDetail(req({ operationId: 'op-a' }));
        const linked = screen.getByRole('region', { name: 'Linked operation' });
        expect(linked).toHaveTextContent('Convoy Alpha');
        expect(linked).not.toHaveTextContent(/never becomes one|nothing is copied|one hull/);
        expect(screen.queryByLabelText('Attach to operation')).toBeNull();
        fireEvent.click(within(linked).getByRole('button', { name: 'Detach' }));
        expect(h.attachOperation).toHaveBeenCalledWith('SR-ABC123', null);
        fireEvent.click(within(linked).getByRole('button', { name: 'Open operation' }));
        expect(h.viewOperationDetails).toHaveBeenCalledWith(expect.objectContaining({ id: 'op-a' }));
    });

    it('renders nothing for a viewer whose operations slice does not hold the op, and no attach without request:update', () => {
        h.operations = [];
        const { unmount } = renderDetail(req({ operationId: 'op-zzz' }));
        expect(screen.queryByRole('region', { name: 'Linked operation' })).toBeNull();
        expect(screen.queryByLabelText('Attach to operation')).toBeNull();
        unmount();
        h.operations = ops();
        h.permissions = BOARD_PERMS.filter((p) => p !== 'request:update');
        renderDetail(req());
        expect(screen.queryByLabelText('Attach to operation')).toBeNull();
        expect(screen.queryByRole('region', { name: 'Link an operation' })).toBeNull();
    });
});

describe('the client rating cell', () => {
    const closed = (over: Partial<HydratedServiceRequest> = {}) => req({ status: ServiceRequestStatus.Success, acceptedAt: at(-15 * MIN), closedAt: at(-MIN), ...over });
    const cell = () => screen.getByText('CLIENT RATING').nextElementSibling;

    it('reads "Awaiting the client" for the org while the ask is open, "Declined" once dismissed for good, "Not rated" once rated without stars', () => {
        const { unmount } = renderDetail(closed());
        expect(cell()).toHaveTextContent('Awaiting the client');
        unmount();
        const r2 = renderDetail(closed({ ratingDismissedAt: at(-MIN) }));
        expect(cell()).toHaveTextContent('Declined');
        r2.unmount();
        renderDetail(closed({ rated: true }));
        expect(cell()).toHaveTextContent('Not rated');
    });

    it('never tells the owner they are being awaited', () => {
        asOwner();
        renderDetail(closed());
        expect(cell()).toHaveTextContent('Not rated yet');
        expect(cell()).not.toHaveTextContent('Awaiting the client');
    });
});

describe('A completed job fee on the treasury desk, the line the server sends a finance:view holder', () => {
    const closed = (over: Partial<HydratedServiceRequest> = {}) => req({ status: ServiceRequestStatus.Success, acceptedAt: at(-15 * MIN), closedAt: at(-MIN), uecEarned: 12000, ...over });
    it('each state in its words, and nothing when the read carries none', async () => {
        const { REQUEST_FEE_DESK_WORDS } = await import('../components/views/operations/requestFeeWords');
        for (const state of ['booked', 'written_off', 'no_account', 'account_unusable', 'not_booked', 'unknown'] as const) {
            const { unmount } = renderDetail(closed({ feeOnDesk: state }));
            expect(screen.getByTestId('request-fee-desk')).toHaveTextContent(REQUEST_FEE_DESK_WORDS[state]);
            unmount();
        }
        renderDetail(closed());
        expect(screen.queryByTestId('request-fee-desk')).toBeNull();
        // A fee not booked says why: what stops a booking at completion, or the archived account.
        expect(REQUEST_FEE_DESK_WORDS.not_booked).toContain('when the job completed: Finances was off');
        expect(REQUEST_FEE_DESK_WORDS.account_unusable).toContain('is archived');
    });
});

describe('the mission log — the canvas\'s verbs, the mark and the switch', () => {
    it('the filing entry is the client\'s, names the door ("filed it from" CLIENT HOME) and wears the queued word while the row carries a reason', () => {
        renderDetail(req({ queuedReason: 'duty_off', statusHistory: [
            { status: ServiceRequestStatus.Submitted, updatedAt: at(-20 * MIN), clientVisible: true },
        ] }));
        const log = screen.getByRole('region', { name: 'Mission log' });
        expect(screen.getByTestId('entry-count')).toHaveTextContent('1 entry');
        const entry = within(log).getByTestId('log-entry');
        expect(entry).toHaveTextContent('@cara');
        expect(entry).toHaveTextContent('filed it from');
        expect(within(log).getByTestId('filing-door')).toHaveTextContent('client home');
        expect(within(log).getByText('Queued')).toBeInTheDocument();
        expect(within(log).queryByText('Needs triage')).toBeNull();
    });

    it('a member who logged a walk-in "logged it" for the client', () => {
        renderDetail(req({ door: 'logged_by_member', statusHistory: [
            { status: ServiceRequestStatus.Submitted, updatedAt: at(-20 * MIN), clientVisible: true, updatedBy: member(5, 'Pilot Five') as never },
        ] }));
        const entry = within(screen.getByRole('region', { name: 'Mission log' })).getByTestId('log-entry');
        expect(entry).toHaveTextContent('Pilot Five');
        expect(entry).toHaveTextContent('logged it');
        expect(screen.getByTestId('filing-door')).toHaveTextContent('for the client');
    });

    // The verbs are the canvas's, derived from the stop each entry reached; the crew of that
    // moment is not recorded, so acceptance says "accepted it" and no more.
    it('reads newest first: "closed it" COMPLETED · "moved it to" EN ROUTE · "accepted it" · "triaged it" HIGH · the filing', () => {
        renderDetail(req({
            status: ServiceRequestStatus.Success, acceptedAt: at(-12 * MIN), closedAt: at(-MIN),
            statusHistory: [
                { status: ServiceRequestStatus.Submitted, updatedAt: at(-20 * MIN), clientVisible: true },
                { status: ServiceRequestStatus.Triaged, updatedAt: at(-15 * MIN), clientVisible: true, updatedBy: member(8, 'Rhea Voss') as never },
                { status: ServiceRequestStatus.Accepted, updatedAt: at(-12 * MIN), clientVisible: true, updatedBy: member(9, 'Mira Sovik') as never },
                { status: ServiceRequestStatus.InProgress, updatedAt: at(-8 * MIN), clientVisible: true, note: 'Taking the Cutlass Red.', updatedBy: member(5, 'Pilot Five') as never },
                { status: ServiceRequestStatus.Success, updatedAt: at(-MIN), clientVisible: true, updatedBy: member(5, 'Pilot Five') as never },
            ],
        }));
        const log = screen.getByRole('region', { name: 'Mission log' });
        expect(screen.getByTestId('entry-count')).toHaveTextContent('5 entries');
        const entries = within(log).getAllByTestId('log-entry');
        expect(entries.map((e) => e.textContent)).toEqual([
            expect.stringMatching(/Pilot Fiveclosed itCompleted/),
            expect.stringMatching(/Pilot Fivemoved it toEn route.*Taking the Cutlass Red\./),
            expect.stringMatching(/Mira Sovikaccepted it/),
            expect.stringMatching(/Rhea Vosstriaged itHigh/),
            expect.stringMatching(/@carafiled it fromclient home/),
        ]);
        expect(within(entries[2]).queryByTestId('log-word')).toBeNull();
        expect(within(log).queryByText(/crew of/i)).toBeNull();
        // No raw enum anywhere in the log.
        expect(log).not.toHaveTextContent(/In-Progress|Success/);
    });

    it('marks entries the client thread also shows, and only those; a same-status row with words is "noted"', () => {
        renderDetail(req({
            statusHistory: [
                { status: ServiceRequestStatus.Submitted, updatedAt: at(-20 * MIN), clientVisible: true },
                { status: ServiceRequestStatus.Submitted, updatedAt: at(-15 * MIN), note: 'internal: check the handle', clientVisible: false, updatedBy: member(5, 'Pilot Five') as never },
            ],
        }));
        expect(screen.getAllByTestId('to-the-client')).toHaveLength(1);
        const [note] = within(screen.getByRole('region', { name: 'Mission log' })).getAllByTestId('log-entry');
        expect(note).toHaveTextContent('Pilot Five');
        expect(note).toHaveTextContent('noted');
        expect(note).toHaveTextContent('internal: check the handle');
        expect(within(note).queryByTestId('to-the-client')).toBeNull();
        expect(screen.getAllByText('Needs triage').length).toBeGreaterThan(0);
    });

    // The urgency AT a triage is not recorded — the row carries only its current one — so it
    // rides the NEWEST triage entry alone. A re-triage (Triaged → Triaged, a movement row the
    // server writes with no note) takes the word; the triage it superseded reads bare
    // "triaged it" instead of being re-written with the newer urgency. The triage's own
    // internal note, filed at the same status a moment later, stays "noted".
    it('names the urgency on the newest triage only; an earlier triage a re-triage superseded reads bare "triaged it"', () => {
        renderDetail(req({
            status: ServiceRequestStatus.Triaged, urgency: UrgencyLevel.Critical, triagedAt: at(-15 * MIN),
            statusHistory: [
                { status: ServiceRequestStatus.Submitted, updatedAt: at(-20 * MIN), clientVisible: true },
                { status: ServiceRequestStatus.Triaged, updatedAt: at(-15 * MIN), clientVisible: true, updatedBy: member(8, 'Rhea Voss') as never },
                { status: ServiceRequestStatus.Triaged, updatedAt: at(-5 * MIN), clientVisible: true, updatedBy: member(3, 'Dispatcher Dee') as never },
                { status: ServiceRequestStatus.Triaged, updatedAt: at(-5 * MIN + 1), note: 'Oxygen is the clock.', clientVisible: false, updatedBy: member(3, 'Dispatcher Dee') as never },
            ],
        }));
        const entries = within(screen.getByRole('region', { name: 'Mission log' })).getAllByTestId('log-entry');
        expect(entries.map((e) => e.textContent)).toEqual([
            expect.stringMatching(/Dispatcher Deenoted.*Oxygen is the clock\./),
            expect.stringMatching(/Dispatcher Deetriaged itCritical/),
            expect.stringMatching(/Rhea Vosstriaged it/),
            expect.stringMatching(/@carafiled it fromclient home/),
        ]);
        expect(within(entries[1]).getByTestId('log-word')).toHaveTextContent('Critical');
        expect(within(entries[2]).queryByTestId('log-word')).toBeNull();
        expect(entries[2]).not.toHaveTextContent(/Critical|High/);
    });

    it('passes toClient from the switch — off by default, on when flipped — from the composer under the log', async () => {
        renderDetail(req());
        const log = screen.getByRole('region', { name: 'Mission log' });
        const box = screen.getByLabelText('Mission log entry');
        expect(precedes(within(log).getByTestId('log-entry'), box)).toBe(true);
        expect(box).toHaveAttribute('placeholder', `Add a mission log entry… ${commandKeyWords('Enter')} to send`);
        fireEvent.change(box, { target: { value: 'Crew is fuelling.' } });
        fireEvent.click(screen.getByRole('button', { name: 'Log entry' }));
        await vi.waitFor(() => expect(h.addRequestNote).toHaveBeenCalledWith('SR-ABC123', 'Crew is fuelling.', false));

        fireEvent.change(screen.getByLabelText('Mission log entry'), { target: { value: 'On our way.' } });
        fireEvent.click(screen.getByRole('switch', { name: 'Visible to the client' }));
        fireEvent.click(screen.getByRole('button', { name: 'Log entry' }));
        await vi.waitFor(() => expect(h.addRequestNote).toHaveBeenCalledWith('SR-ABC123', 'On our way.', true));
    });

    describe('who the box is drawn for, and what it sends', () => {
        const onIt = (over: Partial<HydratedServiceRequest> = {}) => req({
            status: ServiceRequestStatus.InProgress, acceptedAt: at(-5 * MIN),
            assignedMembers: [{ id: 5, name: 'Pilot Five' }] as never, assignedMemberIds: [5], ...over,
        });
        const say = (label: string, words: string, button: string) => {
            fireEvent.change(screen.getByLabelText(label), { target: { value: words } });
            fireEvent.click(screen.getByRole('button', { name: button }));
        };

        it('a responder without request:update writes through the crew action, internal unless they flip the switch', async () => {
            h.permissions = ['request:accept'];
            renderDetail(onIt());
            say('Mission log entry', 'Landed', 'Log entry');
            await vi.waitFor(() => expect(h.addCrewNote).toHaveBeenCalledWith('SR-ABC123', 'Landed', false));
            fireEvent.click(screen.getByRole('switch', { name: 'Visible to the client' }));
            say('Mission log entry', 'Ten minutes', 'Log entry');
            await vi.waitFor(() => expect(h.addCrewNote).toHaveBeenCalledWith('SR-ABC123', 'Ten minutes', true));
            expect(h.addRequestNote).not.toHaveBeenCalled();
        });

        it('a responder who does not work the board is told an internal note will not show for them', () => {
            h.permissions = [];
            renderDetail(onIt());
            expect(screen.getByText(/It will not show in this log for you/)).toBeInTheDocument();
        });

        it('a request:update holder keeps the staff action, on the crew or not, closed or not', async () => {
            renderDetail(onIt({ status: ServiceRequestStatus.Success, closedAt: at(-MIN) }));
            say('Mission log entry', 'Paid', 'Log entry');
            await vi.waitFor(() => expect(h.addRequestNote).toHaveBeenCalledWith('SR-ABC123', 'Paid', false));
            expect(h.addCrewNote).not.toHaveBeenCalled();
        });

        it('a member who filed it gets a box to the crew: no internal choice, and it says the crew reads it', async () => {
            asOwner();
            h.permissions = ['request:accept', 'request:create'];
            renderDetail(onIt());
            expect(screen.queryByRole('switch', { name: 'Visible to the client' })).toBeNull();
            expect(screen.queryByText(/internal/i)).toBeNull();
            expect(screen.getByTestId('own-note-hint')).toHaveTextContent('The crew reads this.');
            say('Tell the crew', 'I moved to pad 3', 'Send');
            await vi.waitFor(() => expect(h.addClientNote).toHaveBeenCalledWith('SR-ABC123', 'I moved to pad 3'));
            expect(h.addCrewNote).not.toHaveBeenCalled();
            expect(h.addRequestNote).not.toHaveBeenCalled();
        });

        it('is hidden from everybody else, and from the crew and the requester once the request is closed', () => {
            const none = () => expect(screen.queryByRole('textbox')).toBeNull();
            const closed = { status: ServiceRequestStatus.Success, closedAt: at(-MIN) };
            h.permissions = ['request:accept'];
            renderDetail(onIt({ assignedMembers: [], assignedMemberIds: [] }));
            none();
            cleanup();
            renderDetail(onIt(closed));
            none();
            cleanup();
            asOwner();
            h.permissions = ['request:accept', 'request:create'];
            renderDetail(onIt(closed));
            none();
            cleanup();
            h.permissions = ['request:accept'];
            renderDetail(onIt());
            none();
        });
    });

    // The placeholder promises ⌘↵: a plain Enter is a newline (a log entry may run to more
    // than one line), and the Enter that confirms an IME composition belongs to the composer.
    it('sends on ⌘/Ctrl+Enter alone — a plain Enter, a Shift+Enter and a composing Enter send nothing', async () => {
        renderDetail(req());
        const box = screen.getByLabelText('Mission log entry');
        fireEvent.change(box, { target: { value: 'Two ships down' } });
        fireEvent.keyDown(box, { key: 'Enter' });
        fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
        fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true, isComposing: true });
        expect(h.addRequestNote).not.toHaveBeenCalled();
        fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
        await vi.waitFor(() => expect(h.addRequestNote).toHaveBeenCalledWith('SR-ABC123', 'Two ships down', false));
        expect(h.addRequestNote).toHaveBeenCalledTimes(1);
        fireEvent.change(screen.getByLabelText('Mission log entry'), { target: { value: 'Second' } });
        fireEvent.keyDown(screen.getByLabelText('Mission log entry'), { key: 'Enter', metaKey: true });
        await vi.waitFor(() => expect(h.addRequestNote).toHaveBeenCalledTimes(2));
    });

    // A disabled control drops focus to the document; the box stays enabled while the send is
    // in flight (read-only, busy) and takes focus back once it lands, so the next entry is a
    // keystroke away — not a Tab back into the composer.
    it('keeps the box enabled while sending (read-only + busy) and focuses it again after a successful send', async () => {
        let settle: () => void = () => {};
        h.addRequestNote.mockReturnValueOnce(new Promise<void>((resolve) => { settle = resolve; }));
        renderDetail(req());
        const box = screen.getByLabelText('Mission log entry');
        fireEvent.change(box, { target: { value: 'Crew is fuelling.' } });
        const send = screen.getByRole('button', { name: 'Log entry' });
        send.focus();
        fireEvent.click(send);
        await vi.waitFor(() => expect(box).toHaveAttribute('aria-busy', 'true'));
        expect(box).not.toBeDisabled();
        expect(box).toHaveAttribute('readonly');
        settle();
        await vi.waitFor(() => expect(box).not.toHaveAttribute('aria-busy'));
        expect(box).not.toHaveAttribute('readonly');
        expect(box).toHaveValue('');
        expect(box).toHaveFocus();
    });

    // The entry shows in the log at once, marked Sending, while its write is out; the next read of the slice replaces it with
    // the server's row. A refused entry leaves the log, its words come back to the box, and the server's words are said under
    // the box (never a toast); nothing escapes as an unhandled rejection.
    it('shows the entry in the log at once as Sending, and the next read of the slice replaces it', async () => {
        let settle: () => void = () => {};
        h.addRequestNote.mockReturnValueOnce(new Promise<void>((resolve) => { settle = resolve; }));
        const row = req();
        h.rows = [row];
        const view = renderDetail(row);
        expect(screen.getByTestId('entry-count')).toHaveTextContent('1 entry');
        fireEvent.change(screen.getByLabelText('Mission log entry'), { target: { value: 'Crew is fuelling.' } });
        fireEvent.click(screen.getByRole('button', { name: 'Log entry' }));
        const log = screen.getByRole('region', { name: 'Mission log' });
        expect(within(log).getAllByTestId('log-entry')[0]).toHaveTextContent('Crew is fuelling.');
        expect(within(log).getByTestId('log-sending')).toHaveTextContent('Sending');
        expect(screen.getByTestId('entry-count')).toHaveTextContent('2 entries');
        expect(screen.getByLabelText('Mission log entry')).toHaveValue('');
        settle();
        await vi.waitFor(() => expect(screen.getByLabelText('Mission log entry')).not.toHaveAttribute('aria-busy'));
        // Settled, the paint holds until the read lands: the same slice keeps it on screen.
        expect(within(log).getByTestId('log-sending')).toBeInTheDocument();
        const served = req({ statusHistory: [...(row.statusHistory ?? []), { status: row.status, updatedAt: at(0), updatedBy: h.currentUser as never, note: 'Crew is fuelling.' }] as never });
        h.rows = [served];
        view.rerender(<ServiceRequestDetailView request={served} {...modals} />);
        expect(within(log).queryByTestId('log-sending')).toBeNull();
        expect(within(log).getAllByText('Crew is fuelling.')).toHaveLength(1);
        expect(screen.getByTestId('entry-count')).toHaveTextContent('2 entries');
    });

    // The verify fixes: another act's list, begun before this entry was written, is a new slice. It never takes it off the log.
    // (The second verify) A read that already shows it, its own signal's, takes the Sending line off: it never stands twice.
    it('the entry stays in the log through a list that lands before its own read, and a read that shows it takes the line off', async () => {
        let read: () => void = () => {};
        h.settleRequest.mockReturnValueOnce(new Promise<void>((resolve) => { read = resolve; }));
        const row = req();
        h.rows = [row];
        const view = renderDetail(row);
        const again = (served: HydratedServiceRequest) => { h.rows = [served]; view.rerender(<ServiceRequestDetailView request={served} {...modals} />); };
        fireEvent.change(screen.getByLabelText('Mission log entry'), { target: { value: 'Crew is fuelling.' } });
        fireEvent.click(screen.getByRole('button', { name: 'Log entry' }));
        await vi.waitFor(() => expect(h.settleRequest).toHaveBeenCalledWith('SR-ABC123'));
        const log = screen.getByRole('region', { name: 'Mission log' });
        again({ ...row });
        expect(within(log).getByTestId('log-sending')).toBeInTheDocument();
        again(req({ statusHistory: [...(row.statusHistory ?? []), { status: row.status, updatedAt: at(0), updatedBy: h.currentUser as never, note: 'Crew is fuelling.' }] as never }));
        expect(within(log).queryByTestId('log-sending')).toBeNull();
        expect(within(log).getAllByText('Crew is fuelling.')).toHaveLength(1);
        await act(async () => { read(); });
        expect(within(log).queryByTestId('log-sending')).toBeNull();
        expect(within(log).getAllByText('Crew is fuelling.')).toHaveLength(1);
    });

    it('a refused entry leaves the log, comes back to the box, and the server says why under it, never a toast', async () => {
        h.addRequestNote.mockRejectedValueOnce(new Error('Realtime is down'));
        renderDetail(req());
        const box = screen.getByLabelText('Mission log entry');
        fireEvent.change(box, { target: { value: 'Crew is fuelling.' } });
        fireEvent.click(screen.getByRole('button', { name: 'Log entry' }));
        await vi.waitFor(() => expect(screen.getByTestId('entry-refusal')).toHaveTextContent('Realtime is down'));
        expect(screen.queryByTestId('log-sending')).toBeNull();
        expect(box).toHaveValue('Crew is fuelling.');
        expect(box).not.toHaveAttribute('aria-busy');
        expect(screen.getByRole('button', { name: 'Log entry' })).toBeEnabled();
        expect(h.addToast).not.toHaveBeenCalled();
    });

    // The review fixes: the box cleared at the press, so a refusal landing after the viewer left the record has nowhere on
    // screen to go back to; a toast says it, with the server's words.
    it('a refusal that lands after the viewer has left the record is said by a toast', async () => {
        let refuse: (e: unknown) => void = () => undefined;
        h.addRequestNote.mockReturnValueOnce(new Promise<void>((_resolve, reject) => { refuse = reject; }));
        const view = renderDetail(req());
        fireEvent.change(screen.getByLabelText('Mission log entry'), { target: { value: 'Crew is fuelling.' } });
        fireEvent.click(screen.getByRole('button', { name: 'Log entry' }));
        await vi.waitFor(() => expect(h.addRequestNote).toHaveBeenCalledTimes(1));
        view.unmount();
        expect(h.addToast).not.toHaveBeenCalled();
        refuse(new Error('Realtime is down'));
        await vi.waitFor(() => expect(h.addToast).toHaveBeenCalledWith('The entry was not logged', null, '', expect.objectContaining({ variant: 'error', description: 'Realtime is down' })));
        expect(h.addToast).toHaveBeenCalledTimes(1);
    });

    it('has no composer for a viewer without request:update', () => {
        asOwner();
        renderDetail(req());
        expect(screen.queryByLabelText('Mission log entry')).toBeNull();
        expect(screen.queryByRole('switch')).toBeNull();
    });
});

describe('the rail — the status card, its gates and keys', () => {
    it('is the status word, the ladder, Complete as the primary with Stand down / Responders under it, the explainer and the keys', () => {
        renderDetail(req({ status: ServiceRequestStatus.InProgress, acceptedAt: at(-5 * MIN) }));
        const rail = screen.getByRole('complementary', { name: 'Request rail' });
        const status = within(rail).getByRole('region', { name: 'Status' });
        expect(within(status).getByText('En route').closest('[data-status]')).toHaveAttribute('data-status', 'En route');
        expect(within(status).getByRole('list', { name: 'Ladder' })).toBeInTheDocument();
        const complete = within(status).getByRole('button', { name: 'Complete' });
        const group = within(status).getByRole('group', { name: 'Actions' });
        expect(precedes(complete, group)).toBe(true);
        expect(within(group).getAllByRole('button').map((b) => b.textContent)).toEqual(['Stand down', 'Responders', 'Update', 'Delete']);
        expect(status).toHaveTextContent('Standing down asks for a reason and shows it to the client. Completing asks for an outcome.');
        expect(status).toHaveTextContent('R COMPLETE');
        expect(status).toHaveTextContent('E UPDATE');
        expect(status).toHaveTextContent('C COPY REF');
        fireEvent.click(within(status).getByRole('button', { name: '? Keys' }));
        expect(screen.getByRole('dialog', { name: 'Keyboard' })).toBeInTheDocument();
        // No CREW panel (heading, list, LEAD mark) and no second REF in the rail: the canvas's
        // rail is the status card and LINKED; the crew is one line under the status word.
        expect(within(rail).queryByText('CREW')).toBeNull();
        expect(within(rail).queryByText('LEAD')).toBeNull();
        expect(within(rail).queryByRole('region', { name: 'Crew' })).toBeNull();
        expect(within(rail).queryByText(/REF-/)).toBeNull();
    });

    // Who is on it, in the shape the client's thread line and the queue's disc + count read:
    // the lead's name, "· N crew" once there is more than the lead, the count alone with no
    // lead named, and the queue's word while an active row has nobody on it. A closed row
    // with no crew says nothing — there was no crew to name.
    it('names the lead and the crew size under the status word — the thread\'s crew line — and "Unassigned" on an active row nobody has taken', () => {
        const lead = member(9, 'Mira Sovik');
        const crew = [lead, member(5, 'Pilot Five')];
        const { unmount } = renderDetail(req({
            status: ServiceRequestStatus.InProgress, acceptedAt: at(-5 * MIN),
            leadResponderId: 9, leadResponder: lead as never, assignedMembers: crew as never, assignedMemberIds: [9, 5],
        }));
        const status = () => screen.getByRole('region', { name: 'Status' });
        const line = () => within(status()).getByTestId('crew-line');
        expect(line()).toHaveTextContent('Mira Sovik · 2 crew');
        expect(precedes(within(status()).getByText('En route'), line())).toBe(true);
        expect(precedes(line(), within(status()).getByRole('list', { name: 'Ladder' }))).toBe(true);
        unmount();
        const r2 = renderDetail(req({ status: ServiceRequestStatus.Accepted, acceptedAt: at(-5 * MIN), leadResponderId: 9, leadResponder: lead as never, assignedMembers: [lead] as never, assignedMemberIds: [9] }));
        expect(line()).toHaveTextContent('Mira Sovik');
        expect(line()).not.toHaveTextContent(/crew/);
        r2.unmount();
        const r3 = renderDetail(req({ status: ServiceRequestStatus.Accepted, acceptedAt: at(-5 * MIN), assignedMembers: crew as never, assignedMemberIds: [9, 5] }));
        expect(line()).toHaveTextContent('2 crew');
        r3.unmount();
        const r4 = renderDetail(req());
        expect(line()).toHaveTextContent('Unassigned');
        r4.unmount();
        renderDetail(req({ status: ServiceRequestStatus.Refused, stoodDownReason: 'No', closedAt: at(-MIN) }));
        expect(within(status()).queryByTestId('crew-line')).toBeNull();
    });

    // The crew edited in place on the record, each act painted at once through the kit (useCrewPaint) and the line above
    // moving with it; a refusal takes the paint back with the server's words in place, never a toast.
    describe('the crew in place', () => {
        const MIRA = member(9, 'Mira Sovik');
        const FIVE = member(5, 'Pilot Five');
        const active = () => req({
            status: ServiceRequestStatus.InProgress, acceptedAt: at(-5 * MIN),
            leadResponderId: 9, leadResponder: MIRA as never, assignedMembers: [MIRA, FIVE] as never, assignedMemberIds: [9, 5],
        });
        const status = () => screen.getByRole('region', { name: 'Status' });

        // A dispatcher off the crew: a viewer's own row carries Leave the crew instead of Remove ("leaving it", below).
        beforeEach(() => { h.currentUser = { ...h.currentUser, id: 6, name: 'Dispatcher Six' }; });

        it('a removal paints at once: the row goes and the line moves before the server answers; the read runs once after', async () => {
            let answer: () => void = () => undefined;
            crew.rpcAction.mockImplementationOnce(() => new Promise((resolve) => { answer = () => resolve({}); }));
            renderDetail(active());
            expect(within(status()).getByTestId('crew-line')).toHaveTextContent('Mira Sovik · 2 crew');
            fireEvent.click(within(status()).getByRole('button', { name: 'Remove Pilot Five from the crew' }));
            expect(within(status()).queryByRole('button', { name: 'Remove Pilot Five from the crew' })).toBeNull();
            expect(within(status()).getByTestId('crew-line')).toHaveTextContent('Mira Sovik');
            expect(within(status()).getByTestId('crew-line')).not.toHaveTextContent(/crew/);
            await waitFor(() => expect(crew.rpcAction).toHaveBeenCalledWith('request:remove_responder', { requestId: 'SR-ABC123', memberId: 5 }));
            expect(crew.refreshRequests).not.toHaveBeenCalled();
            answer();
            await waitFor(() => expect(crew.refreshRequests).toHaveBeenCalledTimes(1));
        });

        it('removing the lead paints a crew with no lead (the server clears it), and the line says so', async () => {
            crew.rpcAction.mockImplementationOnce(() => new Promise(() => undefined));
            renderDetail(active());
            fireEvent.click(within(status()).getByRole('button', { name: 'Remove Mira Sovik from the crew' }));
            expect(within(status()).getByTestId('crew-line')).toHaveTextContent('1 crew');
            expect(within(status()).getByTestId('crew-line')).not.toHaveTextContent('Mira Sovik');
        });

        it('Make lead paints the lead at once (set_lead), and the line names them', async () => {
            h.permissions = [...BOARD_PERMS, 'request:set_lead'];
            crew.rpcAction.mockImplementationOnce(() => new Promise(() => undefined));
            renderDetail(active());
            expect(within(status()).queryByRole('button', { name: 'Make Mira Sovik lead' })).toBeNull();
            fireEvent.click(within(status()).getByRole('button', { name: 'Make Pilot Five lead' }));
            expect(within(status()).getByTestId('crew-line')).toHaveTextContent('Pilot Five · 2 crew');
            expect(within(status()).getByRole('button', { name: 'Make Mira Sovik lead' })).toBeInTheDocument();
            await waitFor(() => expect(crew.rpcAction).toHaveBeenCalledWith('request:set_lead', { requestId: 'SR-ABC123', memberId: 5 }));
        });

        it("a refusal takes the paint back and says the server's words in place, never a toast", async () => {
            crew.rpcAction.mockRejectedValueOnce(new Error('Only the crew permission removes a responder.'));
            renderDetail(active());
            fireEvent.click(within(status()).getByRole('button', { name: 'Remove Pilot Five from the crew' }));
            await waitFor(() => expect(within(status()).getByTestId('crew-refusal')).toHaveTextContent('Only the crew permission removes a responder.'));
            expect(within(status()).getByRole('button', { name: 'Remove Pilot Five from the crew' })).toBeInTheDocument();
            expect(within(status()).getByTestId('crew-line')).toHaveTextContent('Mira Sovik · 2 crew');
            expect(h.addToast).not.toHaveBeenCalled();
        });

        it('a refusal that lands after the viewer has left the record is said by a toast (the paint had looked done)', async () => {
            let refuse: (e: unknown) => void = () => undefined;
            crew.rpcAction.mockImplementationOnce(() => new Promise((_resolve, reject) => { refuse = reject; }));
            const view = renderDetail(active());
            fireEvent.click(within(status()).getByRole('button', { name: 'Remove Pilot Five from the crew' }));
            await waitFor(() => expect(crew.rpcAction).toHaveBeenCalledWith('request:remove_responder', { requestId: 'SR-ABC123', memberId: 5 }));
            view.unmount();
            refuse(new Error('Only the crew permission removes a responder.'));
            await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('The member was not removed', null, '', expect.objectContaining({
                variant: 'error', description: 'Only the crew permission removes a responder.',
            })));
            expect(h.addToast).toHaveBeenCalledTimes(1);
        });

        describe('leaving it', () => {
            const LEAVE = 'Leave the crew';
            const mine = () => within(status()).queryByRole('button', { name: LEAVE });
            beforeEach(() => { asBoard(); h.permissions = ['request:accept']; });

            it('asks first, then paints the viewer off and sends no member id; a no sends nothing', async () => {
                h.confirm.mockResolvedValueOnce(false);
                renderDetail(active());
                fireEvent.click(mine()!);
                await waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1));
                expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Leave the crew?', confirmText: LEAVE }));
                await act(() => vi.advanceTimersByTimeAsync(1));
                expect(crew.rpcAction).not.toHaveBeenCalled();
                fireEvent.click(mine()!);
                await waitFor(() => expect(crew.rpcAction).toHaveBeenCalledWith('request:leave_crew', { requestId: 'SR-ABC123' }));
                await waitFor(() => expect(mine()).toBeNull());
                await waitFor(() => expect(crew.refreshRequests).toHaveBeenCalledTimes(1));
                // They work the board, so the record stays open.
                expect(modals.onBack).not.toHaveBeenCalled();
            });

            it('is on their own row alone: nobody else is removable, and their row has no Remove', () => {
                renderDetail(active());
                expect(within(status()).getAllByRole('button', { name: LEAVE })).toHaveLength(1);
                expect(within(status()).queryByRole('button', { name: /from the crew$/ })).toBeNull();
                cleanup();
                asBoard();
                renderDetail(active());
                expect(within(status()).queryByRole('button', { name: 'Remove Pilot Five from the crew' })).toBeNull();
                expect(within(status()).getByRole('button', { name: 'Remove Mira Sovik from the crew' })).toBeInTheDocument();
                expect(mine()).not.toBeNull();
            });

            it('the only one on the crew with somebody else leading: the question says the lead stays, never that nobody is left', async () => {
                h.confirm.mockResolvedValue(false);
                renderDetail({ ...active(), assignedMembers: [FIVE] as never, assignedMemberIds: [5] });
                fireEvent.click(mine()!);
                await waitFor(() => expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: 'You come off this request and its lead stays on it.' })));
            });

            it("a refusal puts them back with the server's words", async () => {
                crew.rpcAction.mockRejectedValueOnce(new Error('This request is closed.'));
                renderDetail(active());
                fireEvent.click(mine()!);
                await waitFor(() => expect(within(status()).getByTestId('crew-refusal')).toHaveTextContent('This request is closed.'));
                expect(mine()).not.toBeNull();
                expect(modals.onBack).not.toHaveBeenCalled();
            });

            it('takes a member who no longer reads the request back to the list', async () => {
                h.permissions = [];
                renderDetail(active());
                fireEvent.click(mine()!);
                await waitFor(() => expect(modals.onBack).toHaveBeenCalledTimes(1));
            });

            it('is hidden off the crew and on a closed request', () => {
                h.currentUser = { ...h.currentUser, id: 6 };
                renderDetail(active());
                expect(mine()).toBeNull();
                cleanup();
                h.currentUser = { ...h.currentUser, id: 5 };
                renderDetail({ ...active(), status: ServiceRequestStatus.Success, closedAt: at(-MIN) });
                expect(mine()).toBeNull();
            });
        });

        it('hides what the viewer may not do: no Make lead without set_lead, no Remove without the crew permission or the lead', () => {
            renderDetail(active());
            expect(within(status()).queryByRole('button', { name: /^Make .* lead$/ })).toBeNull();
            cleanup();
            h.permissions = ['request:set_lead'];
            renderDetail(active());
            expect(within(status()).queryByRole('button', { name: /from the crew$/ })).toBeNull();
            expect(within(status()).getByRole('button', { name: 'Make Pilot Five lead' })).toBeInTheDocument();
            cleanup();
            h.permissions = [];
            renderDetail(active());
            expect(within(status()).queryByTestId('crew-in-place')).toBeNull();
            expect(within(status()).getByTestId('crew-line')).toHaveTextContent('Mira Sovik · 2 crew');
        });
    });

    it('makes Accept the primary on a filed request, with Triage and Dispatch under it', () => {
        renderDetail(req());
        const status = screen.getByRole('region', { name: 'Status' });
        const group = within(status).getByRole('group', { name: 'Actions' });
        expect(precedes(within(status).getByRole('button', { name: 'Accept' }), group)).toBe(true);
        expect(within(group).getAllByRole('button').map((b) => b.textContent)).toEqual(['Triage', 'Dispatch', 'Stand down', 'Update', 'Delete']);
        fireEvent.click(within(group).getByRole('button', { name: 'Triage' }));
        expect(modals.openTriageModal).toHaveBeenCalledTimes(1);
        expect(status).not.toHaveTextContent('R COMPLETE');
    });

    it("Triage and Dispatch start their dialog's code when about to be pressed, and no other action starts any", () => {
        const started = watchDialogCode();
        renderDetail(req());
        const group = within(screen.getByRole('region', { name: 'Status' })).getByRole('group', { name: 'Actions' });
        for (const b of within(group).getAllByRole('button')) fireEvent.pointerDown(b);
        expect(started).toEqual(['triage', 'dispatch']);
    });

    it('gives the owner Cancel while the crew has not moved, and nothing else from the org side', () => {
        asOwner();
        renderDetail(req({ status: ServiceRequestStatus.Accepted, acceptedAt: at(-5 * MIN) }));
        expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
        for (const name of ['Triage', 'Accept', 'Dispatch', 'Launch', 'Complete', 'Stand down', 'Update', 'Delete', 'Responders']) {
            expect(screen.queryByRole('button', { name })).toBeNull();
        }
        expect(screen.getByRole('region', { name: 'Status' })).not.toHaveTextContent(/asks for/);
    });

    it('takes Cancel away once the crew is en route', () => {
        asOwner();
        renderDetail(req({ status: ServiceRequestStatus.InProgress, acceptedAt: at(-5 * MIN) }));
        expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    });

    // activity-5: Launch and Complete are the server's own rule: the permission, and the crew or dispatch.
    describe('Launch and Complete are offered to whoever the server lets do them', () => {
        const MEMBER_PERMS = ['request:start', 'request:complete'];
        const MIRA = member(9, 'Mira Sovik');
        const row = (status: ServiceRequestStatus, ids: number[] = [9]) => req({
            status, acceptedAt: at(-5 * MIN), leadResponderId: 9, leadResponder: MIRA as never,
            assignedMembers: ids.map((id) => (id === 9 ? MIRA : member(id, 'Pilot Five'))) as never, assignedMemberIds: ids,
        });
        const offered = (perms: string[], status: ServiceRequestStatus, ids?: number[], me = 5) => {
            cleanup();
            modals.openCompleteModal.mockClear();
            h.permissions = perms;
            h.currentUser = { ...h.currentUser, id: me };
            renderDetail(row(status, ids));
            fireEvent.keyDown(window, { key: 'r' });
            const complete = screen.queryByRole('button', { name: 'Complete' }) !== null;
            expect(modals.openCompleteModal).toHaveBeenCalledTimes(complete ? 1 : 0);
            return { launch: screen.queryByRole('button', { name: 'Launch' }) !== null, complete };
        };

        it('a member off the crew is offered neither, by the button or by R', () => {
            expect(offered(MEMBER_PERMS, ServiceRequestStatus.InProgress)).toEqual({ launch: false, complete: false });
            expect(offered(MEMBER_PERMS, ServiceRequestStatus.Accepted)).toEqual({ launch: false, complete: false });
        });
        it('a responder, the lead and a dispatcher off the crew are offered both', () => {
            expect(offered(MEMBER_PERMS, ServiceRequestStatus.Accepted, [9, 5])).toEqual({ launch: true, complete: true });
            expect(offered(MEMBER_PERMS, ServiceRequestStatus.InProgress, [9], 9)).toEqual({ launch: false, complete: true });
            expect(offered([...MEMBER_PERMS, 'request:dispatch'], ServiceRequestStatus.Accepted)).toEqual({ launch: true, complete: true });
        });
        it('a lead whose role holds neither permission is offered neither, and keeps the crew they may manage', () => {
            expect(offered([], ServiceRequestStatus.Accepted, [9, 5], 9)).toEqual({ launch: false, complete: false });
            expect(screen.getByRole('button', { name: 'Responders' })).toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'Remove Pilot Five from the crew' })).toBeInTheDocument();
        });
    });

    // activity-8: a member's Cancel closes the request for good, so it is asked first.
    describe("the owner's Cancel asks first", () => {
        it('Keep it writes nothing; confirmed, it stands the request down; the crew is named only when there is one', async () => {
            asOwner();
            h.confirm.mockResolvedValueOnce(false);
            const view = renderDetail(req());
            fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
            await waitFor(() => expect(h.confirm).toHaveBeenCalledWith({
                title: 'Stand this request down?', message: 'This will cancel and close your request.',
                confirmText: 'I no longer need this', cancelText: 'Keep it', variant: 'danger',
            }));
            expect(h.cancelRequest).not.toHaveBeenCalled();
            view.unmount();
            h.confirm.mockResolvedValueOnce(true);
            renderDetail(req({ status: ServiceRequestStatus.Accepted, acceptedAt: at(-5 * MIN), assignedMembers: [member(9, 'Mira Sovik')] as never, assignedMemberIds: [9] }));
            fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
            await waitFor(() => expect(h.cancelRequest).toHaveBeenCalledWith('SR-ABC123'));
            expect(h.confirm).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'The crew turns around. This will cancel and close your request.' }));
        });
        it('is hidden from an owner whose role lacks request:cancel', () => {
            asOwner();
            h.permissions = ['request:create'];
            renderDetail(req());
            expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
        });
    });

    it('R completes, E updates, and A is no longer a key', () => {
        renderDetail(req({ status: ServiceRequestStatus.Accepted, acceptedAt: at(-5 * MIN) }));
        fireEvent.keyDown(window, { key: 'r' });
        expect(modals.openCompleteModal).toHaveBeenCalledTimes(1);
        fireEvent.keyDown(window, { key: 'e' });
        expect(modals.openUpdateStatusModal).toHaveBeenCalledTimes(1);
        fireEvent.keyDown(window, { key: 'a' });
        expect(h.acceptRequest).not.toHaveBeenCalled();
    });

    // A dialog owns the keyboard while it is up. The kit Modal is a native <dialog> that takes
    // Esc through its own `cancel` and never stops the keydown, so without the guard an Esc
    // pressed to dismiss it also left the view; a modal layer that is not a <dialog> (the EAM
    // takeover, a bottom sheet) is role=dialog + aria-modal. R / E / C wait the same way.
    it('Esc, R, E and C do nothing while a dialog is up — the stand-down modal, or any modal role=dialog', () => {
        renderDetail(req({ status: ServiceRequestStatus.Accepted, acceptedAt: at(-5 * MIN) }));
        fireEvent.click(screen.getByRole('button', { name: 'Stand down' }));
        expect(document.querySelector('dialog[open]')).not.toBeNull();
        fireEvent.keyDown(window, { key: 'Escape' });
        fireEvent.keyDown(window, { key: 'r' });
        fireEvent.keyDown(window, { key: 'e' });
        fireEvent.keyDown(window, { key: 'c' });
        expect(modals.onBack).not.toHaveBeenCalled();
        expect(modals.openCompleteModal).not.toHaveBeenCalled();
        expect(modals.openUpdateStatusModal).not.toHaveBeenCalled();
        expect(h.addToast).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Keep it open' }));
        expect(document.querySelector('dialog[open]')).toBeNull();

        // A modal layer that is not a <dialog> (the EAM takeover, a bottom sheet) is role=dialog + aria-modal.
        const frame = document.createElement('div');
        frame.setAttribute('role', 'dialog');
        frame.setAttribute('aria-modal', 'true');
        document.body.appendChild(frame);
        try {
            fireEvent.keyDown(window, { key: 'Escape' });
            fireEvent.keyDown(window, { key: 'r' });
            expect(modals.onBack).not.toHaveBeenCalled();
            expect(modals.openCompleteModal).not.toHaveBeenCalled();
        } finally {
            frame.remove();
        }
        // With nothing up, the keys are live again.
        fireEvent.keyDown(window, { key: 'r' });
        expect(modals.openCompleteModal).toHaveBeenCalledTimes(1);
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(modals.onBack).toHaveBeenCalledTimes(1);
    });

    // The cheatsheet is non-modal (the page stays live behind it), takes focus when it opens so
    // a screen reader lands on it, and Esc closes IT before Esc means "back"; ? toggles it
    // closed too, and the other keys wait while it is up.
    it('? opens the cheatsheet with focus on it (aria-modal false); Esc closes it first, then a second Esc goes back', () => {
        renderDetail(req({ status: ServiceRequestStatus.Accepted, acceptedAt: at(-5 * MIN) }));
        fireEvent.keyDown(window, { key: '?' });
        const sheet = screen.getByRole('dialog', { name: 'Keyboard' });
        expect(sheet).toHaveAttribute('aria-modal', 'false');
        expect(sheet).toHaveFocus();
        fireEvent.keyDown(window, { key: 'r' });
        expect(modals.openCompleteModal).not.toHaveBeenCalled();
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(screen.queryByRole('dialog', { name: 'Keyboard' })).toBeNull();
        expect(modals.onBack).not.toHaveBeenCalled();
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(modals.onBack).toHaveBeenCalledTimes(1);
        // ? toggles it closed as the panel says it does.
        fireEvent.keyDown(window, { key: '?' });
        expect(screen.getByRole('dialog', { name: 'Keyboard' })).toBeInTheDocument();
        fireEvent.keyDown(window, { key: '?' });
        expect(screen.queryByRole('dialog', { name: 'Keyboard' })).toBeNull();
    });
});
