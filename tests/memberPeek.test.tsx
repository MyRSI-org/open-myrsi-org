import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render as rtlRender, screen, fireEvent, cleanup, within } from '@testing-library/react';
import React from 'react';
import { ServiceRequestStatus, UrgencyLevel, ThreatLevel } from '../types';
import type { HydratedServiceRequest, User } from '../types';

// =============================================================================
// The chip's peek on a face drawn alone (MemberPeek), and a service request's people
// =============================================================================
//
// MemberPeek is the linked chip's own code with the caller's face in place of the chip's body, never a second card. Pinned:
//   - a roster member, for a viewer who may open records: a link to the record with the card on hover (after the delay, a
//     pointer that can hover only) and on keyboard focus; the face stays exactly as the caller drew it;
//   - anybody else (off the roster: a Client, a former member; a guest; a viewer who may not open records) is the face alone,
//     with the caller's native tooltip, no link and no card;
//   - a roster member's face is a name block in the report's picture, as the chip is, with its card inside it, so a click on
//     its link is kept in the report's clicks as [name], never as the link's words (which hold the name);
//   - on the request record: the client who is a member, the lead named in the crew line and the faces on the mission log's
//     spine each peek on hover; a Client who filed does not.

const h = vi.hoisted(() => ({
    canOpen: true,
    viewMemberProfile: vi.fn(),
    permissions: [] as string[],
    currentUser: { id: 5, name: 'Pilot Five', avatarUrl: '/a.png', reputation: 12, permissions: [] as string[] } as Record<string, unknown>,
}));

vi.mock('../hooks/useJumpTo', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../hooks/useJumpTo')>()),
    useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: {}, governmentsEnabled: false }),
}));
vi.mock('../lib/viewGates', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/viewGates')>()),
    canOpenView: (view: string) => (view === 'member-record' ? h.canOpen : true),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ viewMemberProfile: h.viewMemberProfile, viewOperationDetails: vi.fn(), viewDossier: vi.fn() }),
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
        hydratedServiceRequests: [],
        updateRequestStatus: vi.fn(), addRequestNote: vi.fn(), settleRequest: vi.fn(), attachOperation: vi.fn(),
        acceptRequest: vi.fn(), refuseRequest: vi.fn(), cancelRequest: vi.fn(), startMission: vi.fn(), deleteRequest: vi.fn(),
    }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: vi.fn(), refreshRequests: vi.fn(), hydratedServiceRequests: [] }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [] }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: [] }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ confirm: vi.fn(), addToast: vi.fn() }) }));
vi.mock('../contexts/PersistentNotificationsContext', () => ({ usePersistentNotifications: () => ({ notifications: [], refresh: vi.fn() }) }));
vi.mock('../services/apiService', () => ({
    default: { getServiceRequest: () => new Promise(() => {}), getStateSubset: () => new Promise(() => {}) },
}));

const { ChipLinksProvider } = await import('../components/layout/ChipLinksProvider');
/** Every chip here draws under the shell's chip links (ChipLinksProvider), as in the app. */
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) =>
    rtlRender(ui, { wrapper: ChipLinksProvider, ...options })) as typeof rtlRender;
const { default: MemberChip, MemberAvatar, MemberPeek } = await import('../components/shared/ui/surface/MemberChip');
const { clickWords } = await import('../lib/capture/envelope');
const { MemberChipRosterContext, EMPTY_MEMBER_CHIP_ROSTER } = await import('../components/shared/ui/surface/memberChipRoster');
const { MemberChipGuestsContext } = await import('../components/shared/ui/surface/memberChipGuests');
const ServiceRequestDetailView = (await import('../components/views/operations/ServiceRequestDetailView')).default;
type Roster = typeof EMPTY_MEMBER_CHIP_ROSTER;

const NOW = Date.parse('2026-09-20T12:00:00.000Z');
const MIN = 60_000;
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

const person = (id: number, name: string, extra: Record<string, unknown> = {}) =>
    ({ id, name, avatarUrl: `/${id}.png`, rsiHandle: name.toLowerCase().replace(/\s+/g, ''), createdAt: '2021-07-14T00:00:00Z', ...extra }) as unknown as User;

const ann = person(1, 'Ann Vale', { rank: { id: 3, name: 'Ensign', iconUrl: '', sortOrder: 3 }, unit: { id: 7, name: 'Alpha Wing' } });
const cara = person(7, 'Cara Client', { rank: { id: 2, name: 'Crewman', iconUrl: '', sortOrder: 2 }, unit: { id: 4, name: 'Salvage' } });
const mira = person(9, 'Mira Sovik', { rank: { id: 5, name: 'Lieutenant', iconUrl: '', sortOrder: 5 }, unit: { id: 7, name: 'Alpha Wing' } });

const roster = (members: User[]): Roster => ({
    byId: new Map(members.map((m) => [m.id, m])),
    shiftFor: () => null,
    shiftsVisible: false,
    clientRoleId: 99,
    prefs: { timezone: 'UTC', dateFormat: 'iso_24h' },
});

const setHover = (fine: boolean) => {
    Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: (q: string) => ({ matches: fine && q.includes('pointer: fine'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }),
    });
};

const peek = () => document.querySelector('[data-member-peek]') as HTMLElement | null;

/** Hover a face's wrapper, wait out the open delay, and hand back the card it shows (or null). */
const hoverPeek = (face: Element): HTMLElement | null => {
    const wrap = face.closest('[data-member-face]') as HTMLElement;
    fireEvent.mouseEnter(wrap);
    act(() => { vi.advanceTimersByTime(400); });
    return peek();
};
const leave = (face: Element) => {
    fireEvent.mouseLeave(face.closest('[data-member-face]') as HTMLElement);
    act(() => { vi.advanceTimersByTime(200); });
};

beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
    h.canOpen = true;
    h.viewMemberProfile.mockReset();
    h.permissions = [];
    h.currentUser = { id: 5, name: 'Pilot Five', avatarUrl: '/a.png', reputation: 12 };
    setHover(true);
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    Reflect.deleteProperty(window, 'matchMedia');
});

describe('MemberPeek: the chip\'s link and peek on a face drawn alone', () => {
    const face = (id: number | null, props: { title?: string } = {}) => (
        <MemberPeek userId={id} now={NOW} {...props}>
            <MemberAvatar person={{ name: 'Ann Vale', avatarUrl: '/1.png' }} size={22} label="Ann Vale" now={NOW} />
        </MemberPeek>
    );

    it('a roster member peeks on hover with the roster\'s card, and the face is the caller\'s, inside a link to the record', () => {
        render(<MemberChipRosterContext value={roster([ann])}>{face(1, { title: 'Ann Vale' })}</MemberChipRosterContext>);
        const link = screen.getByRole('link', { name: "Open Ann Vale's record" });
        expect(link).toHaveAttribute('href', '?view=member-record&member=1');
        expect(link.querySelector('img')).toHaveAttribute('src', '/1.png');
        // The peek speaks the name: no native tooltip beside it.
        expect(link.closest('[data-member-face]')).not.toHaveAttribute('title');
        expect(peek()).toBeNull();
        const card = hoverPeek(link)!;
        expect(card).not.toBeNull();
        expect(card).toHaveAttribute('role', 'tooltip');
        expect(within(card).getByText('Ann Vale')).toBeInTheDocument();
        expect(within(card).getByText(/^Ensign · Alpha Wing/)).toBeInTheDocument();
        expect(link).toHaveAttribute('aria-describedby', card.id);
        leave(link);
        expect(peek()).toBeNull();
        fireEvent.click(link);
        expect(h.viewMemberProfile).toHaveBeenCalledWith(ann);
    });

    it('opens on keyboard focus at once, and never on a pointer that cannot hover', () => {
        setHover(false);
        render(<MemberChipRosterContext value={roster([ann])}>{face(1)}</MemberChipRosterContext>);
        const link = screen.getByRole('link');
        expect(hoverPeek(link)).toBeNull();
        act(() => { link.focus(); });
        expect(peek()).not.toBeNull();
    });

    it("a roster member's face is a name block in the picture, as the chip is, and the card it shows sits inside it", () => {
        const view = render(<MemberChipRosterContext value={roster([ann])}>{face(1)}</MemberChipRosterContext>);
        const wrap = document.querySelector('[data-member-face]')!;
        expect(wrap).toHaveAttribute('data-capture', 'name');
        expect(wrap).toHaveAttribute('data-capture-member', '1');
        expect(wrap).not.toHaveAttribute('data-member-chip');
        const card = hoverPeek(screen.getByRole('link'))!;
        expect(wrap.contains(card)).toBe(true);
        expect(card).not.toHaveAttribute('data-capture');
        view.unmount();

        // A viewer who may not open records sees the face alone, still a name block.
        h.canOpen = false;
        render(<MemberChipRosterContext value={roster([ann])}>{face(1)}</MemberChipRosterContext>);
        expect(document.querySelector('[data-member-face]')).toHaveAttribute('data-capture', 'name');
    });

    it("a click on a face's link is kept in the report's clicks as [name], as a click on the chip is, never by the link's words", () => {
        render(
            <MemberChipRosterContext value={roster([ann])}>
                {face(1)}
                <MemberChip userId={1} density="inline" now={NOW} />
            </MemberChipRosterContext>,
        );
        const [faceLink, chipLink] = screen.getAllByRole('link', { name: "Open Ann Vale's record" });
        expect(faceLink.closest('[data-member-face]')).not.toBeNull();
        expect(chipLink.closest('[data-member-chip]')).not.toBeNull();
        expect(clickWords(faceLink.querySelector('img'))).toBe('[name]');
        expect(clickWords(faceLink)).toBe('[name]');
        expect(clickWords(chipLink.querySelector('img'))).toBe('[name]');
        // The card a face shows is inside the same block.
        const card = hoverPeek(faceLink)!;
        expect(clickWords(card)).toBe('[name]');
    });

    it('somebody the roster does not carry (a Client, a former member), a guest, or a viewer who may not open records: the face alone, its tooltip kept', () => {
        const cases: Array<() => ReturnType<typeof render>> = [
            () => render(<MemberChipRosterContext value={roster([])}>{face(1, { title: 'Ann Vale' })}</MemberChipRosterContext>),
            () => render(
                <MemberChipRosterContext value={roster([ann])}>
                    <MemberChipGuestsContext value={new Map([[1, { handle: 'Sparrow', orgCode: 'CV' }]])}>{face(1, { title: 'Ann Vale' })}</MemberChipGuestsContext>
                </MemberChipRosterContext>,
            ),
            () => { h.canOpen = false; return render(<MemberChipRosterContext value={roster([ann])}>{face(1, { title: 'Ann Vale' })}</MemberChipRosterContext>); },
            () => render(<MemberChipRosterContext value={roster([ann])}>{face(null, { title: 'Ann Vale' })}</MemberChipRosterContext>),
        ];
        for (const draw of cases) {
            const view = draw();
            expect(screen.queryByRole('link')).toBeNull();
            const wrap = document.querySelector('[data-member-face]') as HTMLElement;
            expect(wrap).toHaveAttribute('title', 'Ann Vale');
            expect(wrap.querySelector('img')).toHaveAttribute('src', '/1.png');
            expect(hoverPeek(wrap)).toBeNull();
            view.unmount();
            h.canOpen = true;
        }
    });
});

describe('a service request\'s people peek on hover', () => {
    const req = (over: Partial<HydratedServiceRequest> = {}): HydratedServiceRequest => ({
        id: 'SR-ABC123',
        clientId: 7,
        client: { id: 7, name: 'Cara Client', rsiHandle: 'cara', avatarUrl: '/c.png', createdAt: '2026-03-04T00:00:00.000Z' } as unknown as HydratedServiceRequest['client'],
        serviceType: 'Medical',
        location: 'Lorville',
        description: 'Two ships down.',
        status: ServiceRequestStatus.InProgress,
        urgency: UrgencyLevel.High,
        threatLevel: ThreatLevel.None,
        createdAt: at(-20 * MIN),
        updatedAt: at(-10 * MIN),
        acceptedAt: at(-5 * MIN),
        rated: false,
        leadResponderId: 9,
        leadResponder: mira as never,
        assignedMembers: [mira, ann] as never,
        assignedMemberIds: [9, 1],
        door: 'logged_by_member',
        queuedReason: null,
        statusHistory: [
            { status: ServiceRequestStatus.InProgress, updatedAt: at(-3 * MIN), updatedBy: mira as never, clientVisible: true },
            { status: ServiceRequestStatus.Submitted, updatedAt: at(-20 * MIN), updatedBy: cara as never, clientVisible: true },
        ],
        ...over,
    } as HydratedServiceRequest);
    const noop = vi.fn();
    const renderDetail = (request: HydratedServiceRequest, members: User[]) => render(
        <MemberChipRosterContext value={roster(members)}>
            <ServiceRequestDetailView
                request={request}
                onBack={noop}
                openCompleteModal={noop}
                openRateRequestModal={noop}
                openAddResponderModal={noop}
                openUpdateStatusModal={noop}
                openTriageModal={noop}
                openDispatchModal={noop}
            />
        </MemberChipRosterContext>,
    );

    it('the client who is a member, the lead named in the crew line and the faces on the mission log each peek with their card', () => {
        // A board viewer who cannot change the crew reads it as the crew line (the in-place crew is chips already).
        h.permissions = ['request:accept', 'request:start'];
        renderDetail(req(), [ann, cara, mira]);

        const client = screen.getByRole('region', { name: 'Client' });
        const caraLink = within(client).getByRole('link', { name: "Open Cara Client's record" });
        const caraCard = hoverPeek(caraLink)!;
        expect(caraCard).not.toBeNull();
        expect(within(caraCard).getByText(/^Crewman · Salvage/)).toBeInTheDocument();
        leave(caraLink);

        const line = within(screen.getByRole('region', { name: 'Status' })).getByTestId('crew-line');
        expect(line).toHaveTextContent('Mira Sovik · 2 crew');
        const miraLink = within(line).getByRole('link', { name: "Open Mira Sovik's record" });
        const miraCard = hoverPeek(miraLink)!;
        expect(within(miraCard).getByText(/^Lieutenant · Alpha Wing/)).toBeInTheDocument();
        leave(miraLink);
        // The lead's name is the link's own words: a click on it is kept as [name], never as the name.
        expect(clickWords(within(line).getByText('Mira Sovik'))).toBe('[name]');
        expect(clickWords(caraLink.querySelector('img') ?? caraLink)).toBe('[name]');

        const log = screen.getByRole('region', { name: 'Mission log' });
        const spine = within(log).getAllByRole('link');
        expect(spine.map((a) => a.getAttribute('aria-label')).sort()).toEqual(["Open Cara Client's record", "Open Mira Sovik's record"]);
        const logCard = hoverPeek(within(log).getByRole('link', { name: "Open Mira Sovik's record" }))!;
        expect(within(logCard).getByText('Mira Sovik')).toBeInTheDocument();
    });

    it('a Client who filed is not on the roster: their face is drawn alone, never a link or a card', () => {
        h.permissions = ['request:accept', 'request:start'];
        renderDetail(req({ door: 'client_home' }), [ann, mira]);
        const client = screen.getByRole('region', { name: 'Client' });
        expect(within(client).queryByRole('link')).toBeNull();
        const face = client.querySelector('[data-member-face]')!;
        expect(face).not.toBeNull();
        expect(hoverPeek(face)).toBeNull();
    });
});
