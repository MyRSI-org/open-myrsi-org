import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act, cleanup, waitFor } from '@testing-library/react';

// =============================================================================
// v16 Events EB: New event, hidden never greyed, through the app's routing.
//   - the form behind operations:create (without it the route lands on the Events tab);
//   - A unit only when the org has units; Allies too only when a partner holds joint operations both ways AND that read landed
//     (a failed read says so and offers nothing); the public switch only for admin:config:branding, never on a unit's event;
//   - the place picker only for org:places:view, its choice filling the words;
//   - Post it sends exactly the form; the poster is told what Discord answered; the form swaps for the new event's page.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    units: [] as Array<{ id: number; name: string }>,
    features: {} as Record<string, { enabled: boolean }>,
    reads: [] as string[],
    answer: (_subset: string): unknown => null,
    fail: new Set<string>(),
    rpc: vi.fn(),
    toast: vi.fn(),
    fmt: Object.assign(() => '', { date: () => '', time: () => '', prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Kael', organizationId: 'org-1', roleId: 2 }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: h.rpc, units: h.units, orgMeta: { features: h.features, clientRoleId: 9 } }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.toast, confirm: vi.fn() }) }));
vi.mock('../components/views/operations/centre/OperationsCentre', () => ({ default: () => <p data-testid="board">The board</p> }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: vi.fn(async (subset: string) => {
            h.reads.push(subset);
            if ([...h.fail].some((f) => subset.startsWith(f))) throw Object.assign(new Error('Failed'), { status: 500 });
            return h.answer(subset);
        }),
    },
}));

const { EventsHarness } = await import('./helpers/eventsHarness');
const { evRow, evList, evDetail, EV_B } = await import('./helpers/eventsFixtures');
const { CREATE_MISSING } = await import('../components/views/events/EventCreate');
const { DISCORD_WORDS, DISCORD_UNIT_WORDS } = await import('../components/views/events/eventsModel');
type Handle = Parameters<typeof EventsHarness>[0]['handle'];

const PARTNER = { orgId: 'org-2', name: 'Blue Fleet', code: 'BLUE' };

function mount() {
    const handle: Handle = { current: null };
    render(<EventsHarness handle={handle} start={(n) => n.setActiveView('event-new')} />);
    return handle;
}
const audienceWords = () => within(screen.getByTestId('event-audience')).queryAllByRole('radio').map((r) => r.closest('label')?.textContent);
const fill = () => {
    fireEvent.change(screen.getByTestId('event-title'), { target: { value: 'Friday pub night' } });
    fireEvent.change(screen.getByTestId('event-when'), { target: { value: '2026-11-20T19:00' } });
    fireEvent.change(screen.getByTestId('event-place'), { target: { value: 'Area18, ArcCorp' } });
};

beforeEach(() => {
    h.perms = new Set(['operations:view', 'operations:create']);
    h.units = [];
    h.features = { operations: { enabled: true }, alliances: { enabled: true } };
    h.reads = [];
    h.fail = new Set();
    h.rpc.mockReset();
    h.toast.mockReset();
    h.answer = (s) => {
        if (s.startsWith('alliance_partners&for=joint_ops')) return { alliancePartners: { for: 'joint_ops', partners: [] } };
        if (s === 'places') return { places: [{ id: 1, name: 'Port Olisar stockroom' }, { id: 2, name: 'Old dock', archivedAt: '2026-01-01T00:00:00Z' }] };
        if (s.startsWith('events&')) return evList([]);
        if (s.startsWith('event_detail&')) return evDetail({}, { id: EV_B });
        return null;
    };
});
afterEach(cleanup);

describe('New event: the route', () => {
    it('without operations:create the address lands on the Events tab and no form is drawn', async () => {
        h.perms.delete('operations:create');
        mount();
        expect(await screen.findByTestId('events-tab')).toBeTruthy();
        expect(screen.queryByTestId('event-create')).toBeNull();
    });
});

describe('New event: who it is for, hidden never greyed', () => {
    it('offers Everyone in the org alone with no units and no partner', async () => {
        mount();
        await screen.findByTestId('event-create');
        expect(h.reads.filter((r) => r.startsWith('alliance_partners'))).toEqual([]);
        expect(audienceWords()).toEqual(['Everyone in the org']);
    });

    it('offers A unit when the org has units, and choosing it asks which', async () => {
        h.units = [{ id: 4, name: 'Wolf Pack' }, { id: 3, name: 'Anvil' }];
        mount();
        await screen.findByTestId('event-create');
        expect(audienceWords()).toEqual(['Everyone in the org', 'A unit']);
        expect(screen.queryByTestId('event-unit')).toBeNull();
        fireEvent.click(screen.getByRole('radio', { name: 'A unit' }));
        const pick = screen.getByTestId('event-unit');
        expect(within(pick).getAllByRole('option').map((o) => o.textContent)).toEqual(['Choose the unit', 'Anvil', 'Wolf Pack']);
    });

    it('offers no Allies too and reads no partners while Alliances is off', async () => {
        h.features = { operations: { enabled: true }, alliances: { enabled: false } };
        mount();
        await screen.findByTestId('event-create');
        expect(audienceWords()).toEqual(['Everyone in the org']);
        expect(h.reads.filter((r) => r.startsWith('alliance_partners'))).toEqual([]);
        expect(screen.queryByTestId('event-allies-unchecked')).toBeNull();
    });
});

describe('New event: the public switch and the place picker', () => {
    it('the switch is absent without admin:config:branding, present with it, and gone again on a unit\'s event', async () => {
        h.units = [{ id: 4, name: 'Wolf Pack' }];
        mount();
        await screen.findByTestId('event-create');
        expect(screen.queryByText('Also show it on our public page')).toBeNull();
        cleanup();
        h.perms.add('admin:config:branding');
        mount();
        expect(await screen.findByText('Also show it on our public page')).toBeTruthy();
        fireEvent.click(screen.getByRole('radio', { name: 'A unit' }));
        expect(screen.queryByText('Also show it on our public page')).toBeNull();
    });

    it('the picker is absent without org:places:view; with it, a live place fills the words', async () => {
        mount();
        await screen.findByTestId('event-create');
        expect(screen.queryByTestId('event-place-pick')).toBeNull();
        expect(h.reads).not.toContain('places');
        cleanup();
        h.perms.add('org:places:view');
        mount();
        const pick = await screen.findByTestId('event-place-pick');
        expect(within(pick).getAllByRole('option').map((o) => o.textContent)).toEqual(['One of our places', 'Port Olisar stockroom']);
        fireEvent.change(pick, { target: { value: '1' } });
        expect((screen.getByTestId('event-place') as HTMLInputElement).value).toBe('Port Olisar stockroom');
    });
});

describe('New event: Post it', () => {
    it('refuses an empty form in words and sends nothing', async () => {
        mount();
        await screen.findByTestId('event-create');
        fireEvent.click(screen.getByTestId('event-post'));
        expect((await screen.findByTestId('event-refusal')).textContent).toBe(CREATE_MISSING);
        expect(h.rpc).not.toHaveBeenCalled();
    });

    it('sends exactly the form, tells the poster what Discord answered, and swaps the form for the new event\'s page', async () => {
        h.perms.add('admin:config:branding');
        h.rpc.mockResolvedValue({ event: evRow({ id: EV_B, title: 'Friday pub night' }), discord: 'no_channel' });
        const nav = mount();
        await screen.findByTestId('event-create');
        fill();
        fireEvent.click(within(screen.getByTestId('event-public')).getByRole('switch'));
        await act(async () => { fireEvent.click(screen.getByTestId('event-post')); });
        expect(h.rpc).toHaveBeenCalledWith('event:post', {
            title: 'Friday pub night', startsAt: '2026-11-20T19:00:00.000Z', placeLabel: 'Area18, ArcCorp', audience: 'org', onPublicPage: true,
        });
        expect(h.toast.mock.calls[0][0]).toBe(`Event posted. ${DISCORD_WORDS.no_channel}`);
        await waitFor(() => expect(nav.current!.view()).toBe('event-detail'));
        expect(nav.current!.eventId()).toBe(EV_B);
        await waitFor(() => expect(h.reads).toContain(`event_detail&id=${EV_B}`));
        expect(await screen.findByTestId('event-page')).toBeTruthy();
    });

    it('a unit\'s event names its unit, never shows publicly, and tells the poster it is not posted to Discord', async () => {
        h.units = [{ id: 4, name: 'Wolf Pack' }];
        h.rpc.mockResolvedValue({ event: evRow({ id: EV_B, audience: 'unit', unitId: 4 }), discord: null });
        mount();
        await screen.findByTestId('event-create');
        fill();
        fireEvent.click(screen.getByRole('radio', { name: 'A unit' }));
        fireEvent.change(screen.getByTestId('event-unit'), { target: { value: '4' } });
        await act(async () => { fireEvent.click(screen.getByTestId('event-post')); });
        expect(h.rpc).toHaveBeenCalledWith('event:post', expect.objectContaining({ audience: 'unit', unitId: 4, onPublicPage: false }));
        expect(h.toast.mock.calls[0][0]).toBe(`Event posted. ${DISCORD_UNIT_WORDS}`);
    });

    // Sweep (eb-events review-correctness): a post that landed but whose answer could not be read must not leave the form
    // open, where a second press would post it twice: the poster is told it posted and lands on the Events tab.
    it('a post that lands with an unreadable answer leaves the form for the Events tab, and is never offered again', async () => {
        h.rpc.mockResolvedValue({ unexpected: true });
        const nav = mount();
        await screen.findByTestId('event-create');
        fill();
        await act(async () => { fireEvent.click(screen.getByTestId('event-post')); });
        expect(h.rpc).toHaveBeenCalledTimes(1);
        expect(h.toast.mock.calls[0][0]).toBe('Event posted.');
        expect(h.toast.mock.calls[0][3]).toMatchObject({ variant: 'warning' });
        await waitFor(() => expect(nav.current!.view()).toBe('operations'));
        expect(screen.queryByTestId('event-create')).toBeNull();
        expect(screen.queryByTestId('event-refusal')).toBeNull();
    });

    it('a refusal is said in the server\'s words on the form, which stays as typed', async () => {
        h.rpc.mockRejectedValue(new Error('An event starts in the future.'));
        const nav = mount();
        await screen.findByTestId('event-create');
        fill();
        await act(async () => { fireEvent.click(screen.getByTestId('event-post')); });
        expect((await screen.findByTestId('event-refusal')).textContent).toBe('An event starts in the future.');
        expect((screen.getByTestId('event-title') as HTMLInputElement).value).toBe('Friday pub night');
        expect(nav.current!.view()).toBe('event-new');
    });
});
