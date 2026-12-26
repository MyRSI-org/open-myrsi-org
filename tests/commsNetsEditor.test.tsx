import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react';
import React from 'react';
import type { CommsNet, OrganizationalUnit, Role } from '../types';
import { floorWords } from '../lib/commsNets';

// =============================================================================
// OPERATE › Comms › Nets, the one place a net is named, ordered, made and deleted. Executed
// against the REAL editor with its contexts mocked.
//   - it reads on mount and lets realtime refresh only while it is on screen (the release);
//   - every carrier is named by its PRODUCT, never "we do" / "our carrier".
//   - hide, don't disable: the first row has no "up", the last no "down"; a unit net has no
//     reorder and no delete; the start-net action is absent on the start net and on a written
//     carrier; a blocked delete offers no Delete button; without radio:manage nothing renders;
//   - the up / down buttons and the drag are ONE write, reorderCommsNets({ keys }); the new
//     order shows at once and reverts, with a toast, when the write is refused.
//   - delete is refused ON THE PAGE with its way out: the start net, a linked unit, and the
//     server's own 409 NET_IN_USE in its words (never with the transport's ref).
//   - create sends a name and a carrier only (the slug is the server's); edit sends only
//     what changed — never the carrier — and each ADVISORY list only when it changed, with
//     the enforced floor stated beside them.
//   - op nets are one line, never a row or a count; a request net is never listed.
// The pure half (components/views/tools/commsNetsModel.ts) is pinned at the bottom.

const net = (over: Partial<CommsNet> & Pick<CommsNet, 'key' | 'name'>): CommsNet => ({
    scope: 'standing', carrier: 'livekit', legacyName: null, purpose: null, frequency: null, callsign: null,
    address: null, port: null, url: null, discordChannelId: null, sortOrder: 10, isStartNet: false,
    access: { hear: [], speak: [] },
    ...over,
});

const TS_KEY = 'net:0f7c1d2e-3a4b-4c5d-8e9f-a0b1c2d3e4f5' as const;
const DISPATCH = net({ key: 'channel:dispatch', name: 'Dispatch', channelSlug: 'dispatch', sortOrder: 10, isStartNet: true, purpose: 'Everyone on shift' });
const TAC1 = net({ key: 'channel:tac-1', name: 'Tac 1', channelSlug: 'tac-1', sortOrder: 20, frequency: '122.8', callsign: 'DUSTOFF' });
const WING = net({ key: TS_KEY, name: 'Wing TS', carrier: 'teamspeak', sortOrder: 30, address: 'ts.example.com', port: 9987 });
const UNIT = net({ key: 'unit:7', scope: 'unit', name: '2nd Recovery', unitId: 7, legacyName: 'SQD-2ND', sortOrder: 0 });
const REQUEST = net({ key: 'net:11111111-2222-4333-8444-555555555555', scope: 'request', name: 'Request SR-K3F9QZ', sortOrder: 0 });

const UNITS: OrganizationalUnit[] = [
    { id: 7, name: '2nd Recovery' },
    { id: 8, name: 'Alpha', linkedChannelId: 'tac-1' },
];
// The roles slice as the boot bundle ships it (lib/db.ts reads id, organization_id, name, description,
// is_system): never a role's grants, so nothing may be derived from them.
const ROLES: Role[] = [{ id: 3, name: 'Wing Lead', description: 'Leads a wing', is_system: false }];

const h = vi.hoisted(() => ({
    perms: ['radio:manage'] as string[],
    livekitReady: true,
    units: [] as unknown[],
    roles: [] as unknown[],
    ctx: {} as Record<string, unknown>,
    listeners: new Set<() => void>(),
    release: vi.fn(),
    addToast: vi.fn(),
    confirm: vi.fn(async (_o?: unknown) => true),
}));

// The provider's state, as a store the editor subscribes to: `land` re-renders the editor there and
// then, the way DataContext's setCommsNets does when a read lands (a write may still be out).
const subscribe = (l: () => void) => { h.listeners.add(l); return () => { h.listeners.delete(l); }; };
vi.mock('../contexts/DataContext', () => ({ useCommsNets: () => React.useSyncExternalStore(subscribe, () => h.ctx) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ units: h.units, roles: h.roles }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ radioConfig: { channelName: '', configured: h.livekitReady } }) }));
// The session's hasPermission reads the ladder (contexts/SessionContext.tsx permissionSatisfied): the editor asks
// for comms:manage, which radio:manage — the role every org already has — satisfies as its alias.
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return { useAuth: () => ({ hasPermission: (p: string) => permissionSatisfied(h.perms, p) }) };
});
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));

const CommsNetsEditor = (await import('../components/views/tools/CommsNetsEditor')).default;
const model = await import('../components/views/tools/commsNetsModel');

const writers = () => ({
    watchCommsNets: vi.fn(() => h.release),
    refreshCommsNets: vi.fn(async () => {}),
    createCommsNet: vi.fn(async (): Promise<{ detailsSaved: boolean }> => ({ detailsSaved: true })),
    updateCommsNet: vi.fn(async () => {}),
    reorderCommsNets: vi.fn(async () => {}),
    deleteCommsNet: vi.fn(async () => {}),
    setCommsNetAccess: vi.fn(async () => {}),
    setStartNet: vi.fn(async () => {}),
    moveToNet: vi.fn(async () => {}),
    // The net form's channel picker reads the guild (pinned in tests/commsNetForm.test.tsx).
    readDiscordChannels: vi.fn(async () => ({ ok: true, guildName: null, botOn: false, channels: [], categories: [] })),
    readNetDiscordRoles: vi.fn(async () => ({ roles: [] })),
});
type Writers = ReturnType<typeof writers>;
let w: Writers;

const seed = (nets: CommsNet[] = [DISPATCH, TAC1, WING, UNIT, REQUEST], over: Record<string, unknown> = {}, permissionChoices: string[] = []) => {
    w = writers();
    h.ctx = { commsNets: { nets, meta: null, permissionChoices }, commsNetsStatus: 'ready', commsNetsRefreshFailed: false, ...w, ...over };
};
/** A nets read lands: the list is replaced and the editor re-renders now. */
const land = (nets: CommsNet[]) => {
    const current = h.ctx.commsNets as { permissionChoices?: string[] } | null;
    h.ctx = { ...h.ctx, commsNets: { nets, meta: null, permissionChoices: current?.permissionChoices ?? [] } };
    for (const l of [...h.listeners]) l();
};

beforeEach(() => {
    h.perms = ['radio:manage'];
    h.livekitReady = true;
    h.units = UNITS;
    h.roles = ROLES;
    h.release.mockReset();
    h.addToast.mockReset();
    h.listeners.clear();
    seed();
});
afterEach(() => cleanup());

const standingTable = () => screen.getByTestId('standing-nets');
/** The standing rows' names, top first (the header row has no net cell). */
const standingOrder = () => within(standingTable()).getAllByRole('row')
    .map(r => r.querySelector('[data-net-key]')?.querySelector('span > span')?.textContent)
    .filter((t): t is string => !!t);
const dialog = () => screen.getByRole('dialog');
const open = (name: string) => fireEvent.click(screen.getByText(name));

describe('reading the nets', () => {
    it('reads on mount through watchCommsNets, and releases the watch on unmount', () => {
        const { unmount } = render(<CommsNetsEditor />);
        // The page's card header is the org's accent (the card-header rule).
        expect(screen.getByRole('heading', { name: 'Nets' }).className).toMatch(/\btext-accent\b/);
        expect(w.watchCommsNets).toHaveBeenCalledTimes(1);
        expect(h.release).not.toHaveBeenCalled();
        unmount();
        expect(h.release).toHaveBeenCalledTimes(1);
    });

    it('while the first read is out: a status, no table, no claim', () => {
        seed([], { commsNets: null, commsNetsStatus: 'loading' });
        render(<CommsNetsEditor />);
        expect(screen.getByRole('status')).toHaveTextContent('Loading the nets…');
        expect(screen.queryByTestId('standing-nets')).toBeNull();
    });

    it('a first read that failed says so and offers the retry', () => {
        seed([], { commsNets: null, commsNetsStatus: 'error' });
        render(<CommsNetsEditor />);
        expect(screen.getByText("The nets didn't load.")).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(w.refreshCommsNets).toHaveBeenCalledTimes(1);
    });

    it('a refresh that failed keeps the list and says it may be out of date', () => {
        seed(undefined, { commsNetsRefreshFailed: true });
        render(<CommsNetsEditor />);
        expect(screen.getByText("Couldn't refresh the nets.")).toBeInTheDocument();
        expect(screen.getByText('This list may be out of date.')).toBeInTheDocument();
        expect(standingOrder()).toEqual(['Dispatch', 'Tac 1', 'Wing TS']);
    });

    it('without comms:manage (or radio:manage, its alias) nothing renders and nothing is read', () => {
        h.perms = ['operations:view'];
        const { container } = render(<CommsNetsEditor />);
        expect(container).toBeEmptyDOMElement();
        expect(w.watchCommsNets).not.toHaveBeenCalled();
    });

    it('comms:manage alone is the gate: the list renders and is read', () => {
        h.perms = ['comms:manage'];
        render(<CommsNetsEditor />);
        expect(screen.getByTestId('comms-nets-editor')).toBeInTheDocument();
        expect(w.watchCommsNets).toHaveBeenCalledTimes(1);
    });
});

describe('the lists', () => {
    it('names every carrier by its product, never "we do" or "our carrier"', () => {
        render(<CommsNetsEditor />);
        const chips = within(standingTable()).getAllByTestId('net-carrier-chip').map(c => c.textContent);
        expect(chips).toEqual(['LiveKit', 'LiveKit', 'TeamSpeak']);
        expect(screen.queryByText(/we do|our carrier/i)).toBeNull();
    });

    it('marks the start net and writes 1c\'s subtitle', () => {
        render(<CommsNetsEditor />);
        const dispatchRow = screen.getByText('Dispatch').closest('[role="row"]') as HTMLElement;
        expect(within(dispatchRow).getByTestId('start-net-chip')).toHaveTextContent('Start net');
        const tacRow = screen.getByText('Tac 1').closest('[role="row"]') as HTMLElement;
        // 1c's grammar without the scope word its own table already says.
        expect(within(tacRow).getByTestId('net-subtitle')).toHaveTextContent(/^freq 122\.8 · callsign DUSTOFF$/);
        expect(within(tacRow).queryByTestId('start-net-chip')).toBeNull();
    });

    it('a unit net: the unit\'s real name, the name the radio still shows under it (never "was"), no reorder', () => {
        render(<CommsNetsEditor />);
        const units = screen.getByTestId('unit-nets');
        expect(within(units).getByText('2nd Recovery')).toBeInTheDocument();
        expect(within(units).getByTestId('net-subtitle')).toHaveTextContent(/^shown as SQD-2ND on the radio$/);
        expect(screen.queryByText(/\bwas SQD|named after/i)).toBeNull();
        expect(within(units).queryByRole('button', { name: /move .* (up|down)/i })).toBeNull();
    });

    it('operation nets are one line — no row, no count — and a request net is never listed', () => {
        render(<CommsNetsEditor />);
        expect(screen.getByTestId('operation-nets')).toHaveTextContent('Operation nets are planned inside each operation.');
        expect(within(screen.getByTestId('operation-nets')).queryByText(/\d/)).toBeNull();
        expect(screen.queryByText('Request SR-K3F9QZ')).toBeNull();
    });

    it('says when no start net is set', () => {
        seed([{ ...DISPATCH, isStartNet: false }, TAC1]);
        render(<CommsNetsEditor />);
        expect(screen.getByTestId('no-start-net')).toHaveTextContent('No start net is set.');
    });
});

describe('order: up / down and drag are one write', () => {
    it('hides, never disables: the first row has no up, the last no down, and no button is disabled', () => {
        render(<CommsNetsEditor />);
        expect(screen.queryByRole('button', { name: 'Move Dispatch up' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Move Dispatch down' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Move Tac 1 up' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Move Tac 1 down' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Move Wing TS down' })).toBeNull();
        for (const b of within(standingTable()).queryAllByRole('button')) expect(b).not.toBeDisabled();
    });

    it('"up" writes the whole order once, shows it at once, and keeps focus on the moved row', async () => {
        let settle: () => void = () => undefined;
        w.reorderCommsNets.mockImplementation(() => new Promise<void>((r) => { settle = r; }));
        render(<CommsNetsEditor />);
        const up = screen.getByRole('button', { name: 'Move Tac 1 up' });
        up.focus();
        await act(async () => { fireEvent.click(up); });
        expect(w.reorderCommsNets).toHaveBeenCalledTimes(1);
        expect(w.reorderCommsNets).toHaveBeenCalledWith({ keys: ['channel:tac-1', 'channel:dispatch', TS_KEY] });
        expect(standingOrder()).toEqual(['Tac 1', 'Dispatch', 'Wing TS']);
        // Tac 1 is first now: it has no "up", so its "down" takes the focus.
        expect(screen.queryByRole('button', { name: 'Move Tac 1 up' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Move Tac 1 down' })).toHaveFocus();
        await act(async () => { settle(); });
    });

    it('a refused reorder reverts and says so', async () => {
        w.reorderCommsNets.mockRejectedValueOnce(new Error('Not allowed.'));
        render(<CommsNetsEditor />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Move Wing TS up' })); });
        expect(standingOrder()).toEqual(['Dispatch', 'Tac 1', 'Wing TS']);
        expect(h.addToast).toHaveBeenCalledWith('The new order was not saved', null, '', { variant: 'error', description: 'Not allowed.' });
    });

    it('a drag onto a row takes its place — the same write the buttons make', async () => {
        render(<CommsNetsEditor />);
        const dt = { dataTransfer: { setData: () => {}, effectAllowed: 'none', dropEffect: 'none' } };
        const handles = screen.getAllByTestId('drag-handle');
        fireEvent.dragStart(handles[2], dt);
        fireEvent.dragOver(screen.getByText('Dispatch'), dt);
        await act(async () => { fireEvent.drop(screen.getByText('Dispatch'), dt); });
        expect(w.reorderCommsNets).toHaveBeenCalledTimes(1);
        expect(w.reorderCommsNets).toHaveBeenCalledWith({ keys: [TS_KEY, 'channel:dispatch', 'channel:tac-1'] });
    });

    it('a drop back on its own row writes nothing', async () => {
        render(<CommsNetsEditor />);
        const dt = { dataTransfer: { setData: () => {}, effectAllowed: 'none', dropEffect: 'none' } };
        fireEvent.dragStart(screen.getAllByTestId('drag-handle')[1], dt);
        await act(async () => { fireEvent.drop(screen.getByText('Tac 1'), dt); });
        expect(w.reorderCommsNets).not.toHaveBeenCalled();
    });
});

describe('delete: the refusal on the page, with its way out', () => {
    it('the start net: stated, with the way out, and no Delete button', () => {
        render(<CommsNetsEditor />);
        open('Dispatch');
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Delete net' }));
        const d = screen.getByTestId('delete-net-refused');
        expect(d).toHaveTextContent("Dispatch can't be deleted yet");
        expect(d).toHaveTextContent('People start on this net. Make another LiveKit net the start net first.');
        expect(within(d).queryByRole('button', { name: /delete/i })).toBeNull();
        expect(w.deleteCommsNet).not.toHaveBeenCalled();
    });

    it('a unit linked to it, read by someone who can\'t open Admin console › Structure › Units: the unit named, and who can unlink it', () => {
        render(<CommsNetsEditor />);
        open('Tac 1');
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Delete net' }));
        const d = screen.getByTestId('delete-net-refused');
        expect(d).toHaveTextContent('Alpha uses this as its unit net. Someone who manages units can unlink it in Admin console › Structure › Units.');
        expect(d).not.toHaveTextContent('linked channel');
        expect(w.deleteCommsNet).not.toHaveBeenCalled();
    });

    it('a unit linked to it, read by a unit manager: the control they will find in Admin console › Structure › Units', () => {
        h.perms = ['radio:manage', 'admin:access', 'admin:config:units'];
        render(<CommsNetsEditor />);
        open('Tac 1');
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Delete net' }));
        expect(screen.getByTestId('delete-net-refused')).toHaveTextContent('Alpha uses this as its unit net. Change its linked channel in Admin console › Structure › Units first.');
    });

    it('admin:config:units alone opens the Units page: sent to the control', () => {
        h.perms = ['radio:manage', 'admin:config:units'];
        render(<CommsNetsEditor />);
        expect(screen.getByTestId('unit-nets-intro')).toHaveTextContent('Listed by unit. A unit\'s net is switched on or off in Admin console › Structure › Units.');
        open('Tac 1');
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Delete net' }));
        expect(screen.getByTestId('delete-net-refused')).toHaveTextContent('Alpha uses this as its unit net. Change its linked channel in Admin console › Structure › Units first.');
    });

    it('admin:access without admin:config:units is no way to the Units page: told who can unlink it', () => {
        h.perms = ['radio:manage', 'admin:access'];
        render(<CommsNetsEditor />);
        expect(screen.getByTestId('unit-nets-intro')).toHaveTextContent('Someone who manages units switches a unit\'s net on or off in Admin console › Structure › Units.');
        open('Tac 1');
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Delete net' }));
        const d = screen.getByTestId('delete-net-refused');
        expect(d).toHaveTextContent('Alpha uses this as its unit net. Someone who manages units can unlink it in Admin console › Structure › Units.');
        expect(d).not.toHaveTextContent('linked channel');
    });

    it('the start net when it is the only LiveKit net: the way out is to make one first', () => {
        seed([DISPATCH, WING, UNIT]);
        render(<CommsNetsEditor />);
        open('Dispatch');
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Delete net' }));
        const d = screen.getByTestId('delete-net-refused');
        expect(d).toHaveTextContent('People start on this net. Make a new LiveKit net and make it the start net first.');
        expect(d).not.toHaveTextContent('Make another');
    });

    it('the server\'s 409 NET_IN_USE without counts is shown in its own words, without the transport\'s ref', async () => {
        w.deleteCommsNet.mockRejectedValueOnce(Object.assign(new Error('Wing TS is still in use. (ref: r-1)'), {
            code: 'NET_IN_USE', body: { message: 'Wing TS is still in use.' },
        }));
        render(<CommsNetsEditor />);
        open('Wing TS');
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Delete net' }));
        expect(screen.getByTestId('delete-net')).toHaveTextContent('Its written details go with it.');
        await act(async () => { fireEvent.click(within(screen.getByTestId('delete-net')).getByRole('button', { name: 'Delete net' })); });
        const refused = screen.getByTestId('delete-net-refused');
        expect(refused).toHaveTextContent('Wing TS is still in use.');
        expect(refused).not.toHaveTextContent('ref:');
    });

    // The page's copy of the units / the start net was out of date, so its own check passed; the
    // server's refusal carries counts, and the page words them for THIS reader.
    const inUse = (startNet: boolean, linkedUnits: number) => {
        const message = 'People start on this net. Make another LiveKit net the start net first. 2 units use this as their unit net. Someone who manages units can unlink them in Admin console › Structure › Units.';
        return Object.assign(new Error(`${message} (ref: r-5)`), { code: 'NET_IN_USE', body: { success: false, message, code: 'NET_IN_USE', startNet, linkedUnits, requestId: 'r-5' } });
    };
    const refuseDelete = async (name: string, e: unknown) => {
        w.deleteCommsNet.mockRejectedValueOnce(e);
        render(<CommsNetsEditor />);
        open(name);
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Delete net' }));
        await act(async () => { fireEvent.click(within(screen.getByTestId('delete-net')).getByRole('button', { name: 'Delete net' })); });
        return within(screen.getByTestId('delete-net-refused')).getAllByRole('listitem').map((li) => li.textContent);
    };

    it('the server\'s refusal with counts: worded for a reader who can\'t open Admin console › Structure › Units, never the server\'s sentence', async () => {
        expect(await refuseDelete('Wing TS', inUse(false, 2))).toEqual([
            '2 units use this as their unit net. Someone who manages units can unlink them in Admin console › Structure › Units.',
        ]);
    });

    it('the server\'s refusal with counts: a unit manager is sent to the control, and the start net\'s way out is this org\'s', async () => {
        // The page thinks Tac 1 is free (no unit links it here, Dispatch is the start net).
        h.perms = ['radio:manage', 'admin:access', 'admin:config:units'];
        h.units = [];
        expect(await refuseDelete('Tac 1', inUse(true, 1))).toEqual([
            'People start on this net. Make another LiveKit net the start net first.',
            'A unit uses this as its unit net. Change its linked channel in Admin console › Structure › Units first.',
        ]);
        cleanup();
        // Tac 1 is the only LiveKit net: "another" is not followable, so the first step is to make one.
        seed([TAC1, WING, UNIT]);
        expect(await refuseDelete('Tac 1', inUse(true, 0))).toEqual([
            'People start on this net. Make a new LiveKit net and make it the start net first.',
        ]);
    });

    it('an unblocked net is deleted by its key', async () => {
        render(<CommsNetsEditor />);
        open('Wing TS');
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Delete net' }));
        await act(async () => { fireEvent.click(within(screen.getByTestId('delete-net')).getByRole('button', { name: 'Delete net' })); });
        expect(w.deleteCommsNet).toHaveBeenCalledWith({ key: TS_KEY });
        // The row leaving the list is the answer: no success toast.
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('a LiveKit net\'s confirm says nobody is cut off', () => {
        seed([{ ...DISPATCH, isStartNet: false }, TAC1]);
        h.units = [];
        render(<CommsNetsEditor />);
        open('Tac 1');
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Delete net' }));
        expect(screen.getByTestId('delete-net')).toHaveTextContent("Nobody on it is cut off. New joins are refused once it's gone.");
    });

    it('a unit net has no Delete (its radio is switched in the unit editor)', () => {
        render(<CommsNetsEditor />);
        open('2nd Recovery');
        expect(within(dialog()).queryByRole('button', { name: 'Delete net' })).toBeNull();
    });
});

describe('create: a name and a carrier, nothing else', () => {
    it('sends { name, carrier } — the slug is the server\'s', async () => {
        render(<CommsNetsEditor />);
        fireEvent.click(screen.getByRole('button', { name: 'New net' }));
        fireEvent.change(within(dialog()).getByLabelText(/^Name/), { target: { value: '  Rescue 1 ' } });
        fireEvent.change(within(dialog()).getByLabelText('Carried by'), { target: { value: 'teamspeak' } });
        await act(async () => { fireEvent.click(within(dialog()).getByRole('button', { name: 'Create net' })); });
        expect(w.createCommsNet).toHaveBeenCalledTimes(1);
        expect(w.createCommsNet).toHaveBeenCalledWith({ name: 'Rescue 1', carrier: 'teamspeak' });
    });

    it('a blank name is refused on the page and nothing is sent', async () => {
        render(<CommsNetsEditor />);
        fireEvent.click(screen.getByRole('button', { name: 'New net' }));
        // Spaces pass the input's own required check; the page's check refuses them.
        fireEvent.change(within(dialog()).getByLabelText(/^Name/), { target: { value: '   ' } });
        await act(async () => { fireEvent.click(within(dialog()).getByRole('button', { name: 'Create net' })); });
        expect(within(dialog()).getByText('Give it a name.')).toBeInTheDocument();
        expect(w.createCommsNet).not.toHaveBeenCalled();
    });

    it('says a LiveKit net cannot be joined yet when LiveKit is not set up', () => {
        h.livekitReady = false;
        render(<CommsNetsEditor />);
        fireEvent.click(screen.getByRole('button', { name: 'New net' }));
        expect(within(dialog()).getByTestId('livekit-not-ready')).toBeInTheDocument();
        fireEvent.change(within(dialog()).getByLabelText('Carried by'), { target: { value: 'mumble' } });
        expect(within(dialog()).queryByTestId('livekit-not-ready')).toBeNull();
    });
});

describe('edit: only what changed, never the carrier; the lists advise, the floor is stated', () => {
    it('a field saves itself as it is left, with only its own column, and no carrier; no Save, no toast', async () => {
        render(<CommsNetsEditor />);
        open('Tac 1');
        const d = dialog();
        expect(within(d).getByTestId('net-carrier')).toHaveTextContent('LiveKit');
        expect(within(d).queryByLabelText(/carried by/i)).toBeNull();
        const purpose = within(d).getByLabelText('Purpose');
        fireEvent.change(purpose, { target: { value: 'Pickup and extraction' } });
        expect(w.updateCommsNet).not.toHaveBeenCalled();
        await act(async () => { fireEvent.blur(purpose); });
        expect(w.updateCommsNet).toHaveBeenCalledTimes(1);
        expect(w.updateCommsNet).toHaveBeenCalledWith({ key: 'channel:tac-1', patch: { purpose: 'Pickup and extraction' } });
        expect(w.setCommsNetAccess).not.toHaveBeenCalled();
        expect(within(d).getByText('Saved just now')).toBeInTheDocument();
        expect(screen.getByTestId('edit-net')).toBeInTheDocument();
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it("a rename is one write, on leaving the field or Enter, never on a pause (a bound Discord channel's topic follows each)", async () => {
        const textKey = 'net:0f7c1d2e-3a4b-4c5d-8e9f-a0b1c2d3e4f6' as const;
        const bound = net({ key: textKey, name: 'Ops chat', carrier: 'discord_text' as CommsNet['carrier'], sortOrder: 40, discordChannelId: '123456789012345678' });
        vi.useFakeTimers();
        try {
            seed([DISPATCH, TAC1, bound]);
            render(<CommsNetsEditor />);
            open('Ops chat');
            const name = within(dialog()).getByLabelText(/^Name/);
            fireEvent.change(name, { target: { value: 'Hangar' } });
            await act(async () => { await vi.advanceTimersByTimeAsync(900); });
            fireEvent.change(name, { target: { value: 'Hangar Bay' } });
            await act(async () => { await vi.advanceTimersByTimeAsync(900); });
            fireEvent.change(name, { target: { value: 'Hangar Bay Two' } });
            await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
            expect(w.updateCommsNet).not.toHaveBeenCalled();
            await act(async () => { fireEvent.blur(name); await vi.advanceTimersByTimeAsync(10); });
            expect(w.updateCommsNet.mock.calls).toEqual([[{ key: textKey, patch: { name: 'Hangar Bay Two' } }]]);
            fireEvent.change(name, { target: { value: 'Hangar Three' } });
            await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
            expect(w.updateCommsNet).toHaveBeenCalledTimes(1);
            await act(async () => { fireEvent.keyDown(name, { key: 'Enter' }); await vi.advanceTimersByTimeAsync(10); });
            expect(w.updateCommsNet).toHaveBeenCalledTimes(2);
            expect(w.updateCommsNet).toHaveBeenLastCalledWith({ key: textKey, patch: { name: 'Hangar Three' } });
        } finally {
            vi.useRealTimers();
        }
    });

    it('an emptied field is cleared with null; a bad port is refused on the page and nothing is sent', async () => {
        render(<CommsNetsEditor />);
        open('Wing TS');
        const d = dialog();
        const port = within(d).getByLabelText('Port');
        fireEvent.change(port, { target: { value: '70000' } });
        await act(async () => { fireEvent.blur(port); });
        expect(within(d).getByText('Not saved. A port is a number from 1 to 65535.')).toBeInTheDocument();
        expect(w.updateCommsNet).not.toHaveBeenCalled();
        fireEvent.change(port, { target: { value: '' } });
        await act(async () => { fireEvent.blur(port); });
        expect(w.updateCommsNet).toHaveBeenCalledWith({ key: TS_KEY, patch: { port: null } });
    });

    it('a list is sent whole, and only the one that changed', async () => {
        render(<CommsNetsEditor />);
        open('Tac 1');
        const hear = within(dialog()).getByTestId('access-hear');
        fireEvent.change(within(hear).getByLabelText('Add to expected to listen'), { target: { value: 'on_duty' } });
        fireEvent.click(within(hear).getByRole('button', { name: 'Add' }));
        fireEvent.change(within(hear).getByLabelText('Add to expected to listen'), { target: { value: 'role' } });
        fireEvent.change(within(hear).getByLabelText('Role'), { target: { value: '3' } });
        fireEvent.click(within(hear).getByRole('button', { name: 'Add' }));
        expect(within(within(hear).getByRole('list')).getByText('Wing Lead')).toBeInTheDocument();
        // A list changes who hears the net: nothing goes until Save.
        expect(w.setCommsNetAccess).not.toHaveBeenCalled();
        await act(async () => { fireEvent.click(within(dialog()).getByRole('button', { name: 'Save' })); });
        expect(w.updateCommsNet).not.toHaveBeenCalled();
        expect(w.setCommsNetAccess).toHaveBeenCalledTimes(1);
        // Sent with its base: the list as the dialog loaded it (empty here).
        expect(w.setCommsNetAccess).toHaveBeenCalledWith({ key: 'channel:tac-1', mode: 'hear', rules: [{ preset: 'on_duty' }, { preset: 'role', roleId: 3 }], baseRuleKeys: [] });
    });

    it('a permission is picked, never typed; nothing picked is refused on the page; the same rule twice is refused', () => {
        // The roles slice as it really ships (no grants): the choices come from the nets read alone.
        seed(undefined, {}, ['operations:view', 'radio:manage']);
        render(<CommsNetsEditor />);
        open('Tac 1');
        const speak = within(dialog()).getByTestId('access-speak');
        fireEvent.change(within(speak).getByLabelText('Add to expected to speak'), { target: { value: 'permission' } });
        const picker = within(speak).getByLabelText('Permission');
        expect(picker.tagName).toBe('SELECT');
        // The server's permissionChoices, as they came.
        expect(within(picker).getAllByRole('option').map(o => o.getAttribute('value'))).toEqual(['', 'operations:view', 'radio:manage']);
        expect(within(speak).queryByRole('textbox')).toBeNull();
        fireEvent.click(within(speak).getByRole('button', { name: 'Add' }));
        expect(within(speak).getByRole('alert')).toHaveTextContent('Pick a permission.');
        fireEvent.change(picker, { target: { value: 'operations:view' } });
        fireEvent.click(within(speak).getByRole('button', { name: 'Add' }));
        expect(within(within(speak).getByRole('list')).getByText('operations:view')).toBeInTheDocument();
        fireEvent.change(within(speak).getByLabelText('Add to expected to speak'), { target: { value: 'everyone' } });
        fireEvent.click(within(speak).getByRole('button', { name: 'Add' }));
        fireEvent.click(within(speak).getByRole('button', { name: 'Add' }));
        expect(within(speak).getByRole('alert')).toHaveTextContent('That is already on the list.');
        expect(within(speak).getAllByRole('listitem')).toHaveLength(2);
    });

    it('says the lists are a record, not a gate, and states the floor the server enforces', () => {
        render(<CommsNetsEditor />);
        open('Tac 1');
        expect(within(dialog()).getByText(/a record, not a gate/)).toBeInTheDocument();
        expect(within(dialog()).getByTestId('net-floor')).toHaveTextContent(floorWords('standing'));
        cleanup();
        render(<CommsNetsEditor />);
        open('2nd Recovery');
        expect(within(dialog()).getByTestId('net-floor')).toHaveTextContent(floorWords('unit'));
    });

    it('on a carrier MyRSI does not gate, "Who can join" names that carrier and states no rule of MyRSI\'s', () => {
        render(<CommsNetsEditor />);
        open('Wing TS');
        const floor = within(dialog()).getByTestId('net-floor');
        expect(floor).toHaveTextContent('TeamSpeak decides who can join this net, not MyRSI.');
        expect(floor).not.toHaveTextContent(floorWords('standing'));
    });

    it('a unit net\'s name is the unit\'s: shown, not an input; the radio\'s name stated as it is today; the way to rename for who reads it', () => {
        render(<CommsNetsEditor />);
        open('2nd Recovery');
        expect(within(dialog()).queryByLabelText(/^Name/)).toBeNull();
        expect(within(dialog()).getByTestId('unit-name-note')).toHaveTextContent(/^Shown as SQD-2ND on the radio\. Someone who manages units can rename it in Admin console › Structure › Units\.$/);
        expect(within(dialog()).queryByText(/\bWas SQD|Named after/)).toBeNull();
        cleanup();
        h.perms = ['radio:manage', 'admin:access', 'admin:config:units'];
        render(<CommsNetsEditor />);
        open('2nd Recovery');
        expect(within(dialog()).getByTestId('unit-name-note')).toHaveTextContent(/^Shown as SQD-2ND on the radio\. Rename the unit in Admin console › Structure › Units to rename its net\.$/);
    });

    it('a unit net is never told to make a new net for another carrier; a standing net is', () => {
        render(<CommsNetsEditor />);
        open('2nd Recovery');
        expect(within(dialog()).getByTestId('net-carrier-note')).toHaveTextContent(/^Voice runs on the org's LiveKit server\.$/);
        expect(within(dialog()).queryByText(/make a new net/i)).toBeNull();
        cleanup();
        render(<CommsNetsEditor />);
        open('Tac 1');
        expect(within(dialog()).getByTestId('net-carrier-note')).toHaveTextContent('A net keeps its carrier. To use another, make a new net.');
    });

    it('the start net: made from a LiveKit net by its slug; absent on the start net and on a written carrier', async () => {
        render(<CommsNetsEditor />);
        open('Tac 1');
        await act(async () => { fireEvent.click(within(dialog()).getByRole('button', { name: 'Make this the start net' })); });
        expect(w.setStartNet).toHaveBeenCalledWith('tac-1');
        // The dialog's Start net mark is the answer once the nets read lands: no success toast.
        expect(h.addToast).not.toHaveBeenCalled();
        cleanup();
        render(<CommsNetsEditor />);
        open('Dispatch');
        expect(within(dialog()).queryByRole('button', { name: 'Make this the start net' })).toBeNull();
        expect(within(dialog()).getByTestId('start-net')).toHaveTextContent('The radio opens on this net when someone turns it on.');
        cleanup();
        render(<CommsNetsEditor />);
        open('Wing TS');
        expect(within(dialog()).queryByTestId('start-net')).toBeNull();
    });

    it('a refused field says the server\'s words under it, keeps what was typed, and the dialog stays open', async () => {
        w.updateCommsNet.mockRejectedValueOnce(new Error('That name is taken.'));
        render(<CommsNetsEditor />);
        open('Tac 1');
        const name = within(dialog()).getByLabelText(/^Name/);
        fireEvent.change(name, { target: { value: 'Dispatch' } });
        await act(async () => { fireEvent.blur(name); });
        expect(w.updateCommsNet).toHaveBeenCalledWith({ key: 'channel:tac-1', patch: { name: 'Dispatch' } });
        expect(within(dialog()).getByRole('alert')).toHaveTextContent('Not saved. That name is taken.');
        expect(name).toHaveValue('Dispatch');
        expect(screen.getByTestId('edit-net')).toBeInTheDocument();
    });

    // ── The review fixes ──
    const closeButton = () => within(dialog()).getByRole('button', { name: 'Cancel' });

    it('a value typed behind a write still out always goes, even back to what the net held before it (the server ends on the box)', async () => {
        render(<CommsNetsEditor />);
        open('Tac 1');
        let finish: () => void = () => undefined;
        w.updateCommsNet.mockImplementationOnce(() => new Promise<void>((res) => { finish = res; }));
        const purpose = within(dialog()).getByLabelText('Purpose');
        fireEvent.change(purpose, { target: { value: 'Medevac' } });
        await act(async () => { fireEvent.blur(purpose); });
        expect(w.updateCommsNet).toHaveBeenCalledTimes(1);
        // Emptied again while write 1 is out: the value the net opened on.
        fireEvent.change(purpose, { target: { value: '' } });
        await act(async () => { fireEvent.blur(purpose); });
        await act(async () => { land([DISPATCH, { ...TAC1, purpose: 'Medevac' }, WING, UNIT, REQUEST]); finish(); });
        await vi.waitFor(() => expect(w.updateCommsNet).toHaveBeenCalledTimes(2));
        expect(w.updateCommsNet).toHaveBeenLastCalledWith({ key: 'channel:tac-1', patch: { purpose: null } });
        expect(purpose).toHaveValue('');
    });

    it('fieldPatch: one column from the typed value alone, trimmed, an emptied field null, the port a number', () => {
        expect(model.fieldPatch('purpose', '  Medevac ')).toEqual({ purpose: 'Medevac' });
        expect(model.fieldPatch('purpose', '   ')).toEqual({ purpose: null });
        expect(model.fieldPatch('port', '9987')).toEqual({ port: 9987 });
        expect(model.fieldPatch('port', '')).toEqual({ port: null });
        expect(model.fieldPatch('name', ' Tac 2 ')).toEqual({ name: 'Tac 2' });
    });

    it('Close waits for a field write still out: refused, the dialog stays open with the words on the line; written, it closes', async () => {
        w.updateCommsNet.mockRejectedValueOnce(new Error('That name is taken.'));
        render(<CommsNetsEditor />);
        open('Tac 1');
        const name = within(dialog()).getByLabelText(/^Name/);
        fireEvent.change(name, { target: { value: 'Dispatch' } });
        // Pressing Close: the field is left first (its write goes), then the click.
        await act(async () => { fireEvent.blur(name); fireEvent.click(closeButton()); });
        await vi.waitFor(() => expect(within(dialog()).getByRole('alert')).toHaveTextContent('Not saved. That name is taken.'));
        expect(screen.getByTestId('edit-net')).toBeInTheDocument();
        expect(h.addToast).not.toHaveBeenCalled();
        fireEvent.change(name, { target: { value: 'Tac Two' } });
        await act(async () => { fireEvent.blur(name); fireEvent.click(closeButton()); });
        await vi.waitFor(() => expect(screen.queryByTestId('edit-net')).toBeNull());
        expect(w.updateCommsNet).toHaveBeenLastCalledWith({ key: 'channel:tac-1', patch: { name: 'Tac Two' } });
    });

    it('a bad port typed before Close keeps the dialog open with the words; nothing is sent', async () => {
        render(<CommsNetsEditor />);
        open('Wing TS');
        const port = within(dialog()).getByLabelText('Port');
        fireEvent.change(port, { target: { value: '70000' } });
        await act(async () => { fireEvent.blur(port); fireEvent.click(closeButton()); });
        await vi.waitFor(() => expect(within(dialog()).getByText('Not saved. A port is a number from 1 to 65535.')).toBeInTheDocument());
        expect(screen.getByTestId('edit-net')).toBeInTheDocument();
        expect(w.updateCommsNet).not.toHaveBeenCalled();
    });

    it('Save waits for a field write still out and closes once it is written; refused, the dialog stays open with the words', async () => {
        let finish: () => void = () => undefined;
        w.updateCommsNet.mockImplementationOnce(() => new Promise<void>((res) => { finish = res; }));
        render(<CommsNetsEditor />);
        open('Tac 1');
        const purpose = within(dialog()).getByLabelText('Purpose');
        fireEvent.change(purpose, { target: { value: 'Medevac' } });
        await act(async () => { fireEvent.blur(purpose); fireEvent.click(within(dialog()).getByRole('button', { name: 'Save' })); });
        expect(screen.getByTestId('edit-net')).toBeInTheDocument();
        await act(async () => { finish(); });
        await vi.waitFor(() => expect(screen.queryByTestId('edit-net')).toBeNull());
        cleanup();
        w.updateCommsNet.mockRejectedValueOnce(new Error('That name is taken.'));
        render(<CommsNetsEditor />);
        open('Tac 1');
        const name = within(dialog()).getByLabelText(/^Name/);
        fireEvent.change(name, { target: { value: 'Dispatch' } });
        await act(async () => { fireEvent.blur(name); fireEvent.click(within(dialog()).getByRole('button', { name: 'Save' })); });
        await vi.waitFor(() => expect(within(dialog()).getByRole('alert')).toHaveTextContent('Not saved. That name is taken.'));
        expect(screen.getByTestId('edit-net')).toBeInTheDocument();
        expect(w.setCommsNetAccess).not.toHaveBeenCalled();
    });

    it('a field refused after the editor has gone (the viewer left with it out) is said by a toast, in the server\'s words', async () => {
        let refuse: (e: unknown) => void = () => undefined;
        w.updateCommsNet.mockImplementationOnce(() => new Promise<void>((_res, rej) => { refuse = rej; }));
        const view = render(<CommsNetsEditor />);
        open('Tac 1');
        const name = within(dialog()).getByLabelText(/^Name/);
        fireEvent.change(name, { target: { value: 'Dispatch' } });
        await act(async () => { fireEvent.blur(name); });
        expect(w.updateCommsNet).toHaveBeenCalledTimes(1);
        view.unmount();
        expect(h.addToast).not.toHaveBeenCalled();
        refuse(new Error('That name is taken.'));
        await vi.waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Your change to Tac 1 was not saved', null, '', { variant: 'error', description: 'That name is taken.' }));
        expect(h.addToast).toHaveBeenCalledTimes(1);
    });
});

// ── The review's fold ────────────────────────────────────────────────────────────────────────────

describe('a list that changed underneath (409 STALE_LIST)', () => {
    const WORDS = 'Someone changed this list while you had it open. Reload it and try again.';
    const RELOADED = 'Someone changed this list while you had it open. It now shows their version; make your change again.';
    const stale = () => Object.assign(new Error(`${WORDS} (ref: r-9)`), { code: 'STALE_LIST', body: { message: WORDS } });
    const loaded = { ...TAC1, access: { hear: [{ preset: 'everyone' as const }], speak: [] } };
    const hear = () => within(dialog()).getByTestId('access-hear');
    const speak = () => within(dialog()).getByTestId('access-speak');
    const chips = (list: HTMLElement) => within(list).queryAllByRole('listitem').map(li => li.textContent);
    const add = (list: () => HTMLElement, label: string, preset: string) => {
        fireEvent.change(within(list()).getByLabelText(label), { target: { value: preset } });
        fireEvent.click(within(list()).getByRole('button', { name: 'Add' }));
    };
    const save = async () => { await act(async () => { fireEvent.click(within(dialog()).getByRole('button', { name: 'Save' })); }); };

    it('refused: the list reloads from the fresh read, the words say so, and the next save carries the new base', async () => {
        const fresh = { ...TAC1, access: { hear: [{ preset: 'everyone' as const }, { preset: 'role' as const, roleId: 3 }], speak: [] } };
        seed([DISPATCH, loaded, WING, UNIT]);
        w.setCommsNetAccess.mockImplementationOnce(async () => {
            // The writer re-reads the nets, and that read lands, before the refusal reaches the dialog (DataContext).
            land([DISPATCH, fresh, WING, UNIT]);
            throw stale();
        });
        render(<CommsNetsEditor />);
        open('Tac 1');
        add(hear, 'Add to expected to listen', 'on_duty');
        await save();
        expect(w.setCommsNetAccess).toHaveBeenLastCalledWith({
            key: 'channel:tac-1', mode: 'hear', rules: [{ preset: 'everyone' }, { preset: 'on_duty' }], baseRuleKeys: ['everyone|||'],
        });
        // The server's list, never the refused edit, and words that match what happened (no "Reload it").
        expect(chips(hear())).toEqual(['Everyone', 'Wing Lead']);
        const error = screen.getByTestId('edit-net-error');
        expect(error).toHaveTextContent(RELOADED);
        expect(error).not.toHaveTextContent(/reload it|ref:/i);

        add(hear, 'Add to expected to listen', 'on_duty');
        await save();
        expect(w.setCommsNetAccess).toHaveBeenLastCalledWith({
            key: 'channel:tac-1', mode: 'hear',
            rules: [{ preset: 'everyone' }, { preset: 'role', roleId: 3 }, { preset: 'on_duty' }],
            baseRuleKeys: ['everyone|||', 'role|||3'],
        });
    });

    it('only the refused list reloads: the other list\'s unsaved change is kept, on the base the viewer loaded', async () => {
        // Someone else changed BOTH lists; the Save stops at the first refusal, so speak was never sent.
        const fresh = { ...TAC1, access: { hear: [{ preset: 'everyone' as const }, { preset: 'role' as const, roleId: 3 }], speak: [{ preset: 'on_duty' as const }] } };
        seed([DISPATCH, loaded, WING, UNIT]);
        w.setCommsNetAccess.mockImplementationOnce(async () => {
            land([DISPATCH, fresh, WING, UNIT]);
            throw stale();
        });
        render(<CommsNetsEditor />);
        open('Tac 1');
        add(hear, 'Add to expected to listen', 'on_duty');
        add(speak, 'Add to expected to speak', 'everyone');
        await save();
        expect(w.setCommsNetAccess).toHaveBeenCalledTimes(1);
        expect(chips(hear())).toEqual(['Everyone', 'Wing Lead']);
        // Kept: the viewer's change, not the fresh list and not "Nobody listed."
        expect(chips(speak())).toEqual(['Everyone']);
        expect(screen.getByTestId('edit-net-error')).toHaveTextContent(RELOADED);

        // Saved again: hear is unchanged now, so only speak goes — still checked against the list the viewer loaded (empty).
        await save();
        expect(w.setCommsNetAccess).toHaveBeenCalledTimes(2);
        expect(w.setCommsNetAccess).toHaveBeenLastCalledWith({ key: 'channel:tac-1', mode: 'speak', rules: [{ preset: 'everyone' }], baseRuleKeys: [] });
    });

    it('a list written before the refusal takes what was written as its base; the refused one reloads', async () => {
        // hear goes through; speak is refused (someone changed it).
        const fresh = { ...TAC1, access: { hear: [{ preset: 'everyone' as const }, { preset: 'on_duty' as const }], speak: [{ preset: 'role' as const, roleId: 3 }] } };
        seed([DISPATCH, loaded, WING, UNIT]);
        w.setCommsNetAccess
            .mockImplementationOnce(async () => {})
            .mockImplementationOnce(async () => {
                land([DISPATCH, fresh, WING, UNIT]);
                throw stale();
            });
        render(<CommsNetsEditor />);
        open('Tac 1');
        add(hear, 'Add to expected to listen', 'on_duty');
        add(speak, 'Add to expected to speak', 'everyone');
        await save();
        expect(w.setCommsNetAccess).toHaveBeenCalledTimes(2);
        expect(chips(hear())).toEqual(['Everyone', 'On duty']);
        expect(chips(speak())).toEqual(['Wing Lead']);
        expect(screen.getByTestId('edit-net-error')).toHaveTextContent(RELOADED);
        expect(h.addToast).not.toHaveBeenCalled();

        // hear is not sent again (it is what the server holds); speak goes on the fresh base.
        add(speak, 'Add to expected to speak', 'everyone');
        await save();
        expect(w.setCommsNetAccess).toHaveBeenCalledTimes(3);
        expect(w.setCommsNetAccess).toHaveBeenLastCalledWith({
            key: 'channel:tac-1', mode: 'speak', rules: [{ preset: 'role', roleId: 3 }, { preset: 'everyone' }], baseRuleKeys: ['role|||3'],
        });
        expect(h.addToast).toHaveBeenCalledWith('Saved Tac 1', null, '', { variant: 'success' });
    });

    it('when the fresh read never lands, nothing reloads and the server\'s sentence (which asks for a reload) stays', async () => {
        seed([DISPATCH, loaded, WING, UNIT]);
        w.setCommsNetAccess.mockRejectedValueOnce(stale());
        render(<CommsNetsEditor />);
        open('Tac 1');
        add(hear, 'Add to expected to listen', 'on_duty');
        await save();
        expect(chips(hear())).toEqual(['Everyone', 'On duty']);
        expect(screen.getByTestId('edit-net-error')).toHaveTextContent(WORDS);
        expect(screen.getByTestId('edit-net-error')).not.toHaveTextContent('It now shows their version');
    });

    it('any other refusal keeps what the viewer typed, even when a fresh read lands', async () => {
        seed([DISPATCH, loaded, WING, UNIT]);
        w.setCommsNetAccess.mockImplementationOnce(async () => {
            land([DISPATCH, { ...loaded, access: { hear: [], speak: [] } }, WING, UNIT]);
            throw new Error('That rule isn\'t one of the five presets.');
        });
        render(<CommsNetsEditor />);
        open('Tac 1');
        add(hear, 'Add to expected to listen', 'on_duty');
        await save();
        expect(chips(hear())).toEqual(['Everyone', 'On duty']);
        expect(screen.getByTestId('edit-net-error')).toHaveTextContent('That rule isn\'t one of the five presets.');
    });
});

describe('the edit dialog\'s Delete, presets and create', () => {
    it('"Delete net" with unsaved changes asks the kit discard question first, never the browser box; kept, nothing leaves', async () => {
        const browser = vi.spyOn(window, 'confirm');
        h.confirm.mockReset();
        h.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        try {
            render(<CommsNetsEditor />);
            open('Wing TS');
            const hear = within(dialog()).getByTestId('access-hear');
            fireEvent.change(within(hear).getByLabelText('Add to expected to listen'), { target: { value: 'on_duty' } });
            fireEvent.click(within(hear).getByRole('button', { name: 'Add' }));
            await act(async () => { fireEvent.click(within(dialog()).getByRole('button', { name: 'Delete net' })); });
            expect(h.confirm).toHaveBeenCalledTimes(1);
            expect(h.confirm).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Discard your changes?', confirmText: 'Discard' }));
            expect(screen.getByTestId('edit-net')).toBeInTheDocument();
            expect(screen.queryByTestId('delete-net')).toBeNull();
            await act(async () => { fireEvent.click(within(dialog()).getByRole('button', { name: 'Delete net' })); });
            expect(h.confirm).toHaveBeenCalledTimes(2);
            expect(screen.getByTestId('delete-net')).toBeInTheDocument();
            expect(browser).not.toHaveBeenCalled();
        } finally {
            browser.mockRestore();
        }
    });

    it('a clean dialog goes straight to the delete question', () => {
        const ask = vi.spyOn(window, 'confirm');
        try {
            render(<CommsNetsEditor />);
            open('Wing TS');
            fireEvent.click(within(dialog()).getByRole('button', { name: 'Delete net' }));
            expect(ask).not.toHaveBeenCalled();
            expect(screen.getByTestId('delete-net')).toBeInTheDocument();
        } finally {
            ask.mockRestore();
        }
    });

    it('a preset with nothing to pick from is not offered (hide, don\'t disable)', () => {
        const presets = () => within(within(dialog()).getByTestId('access-hear')).getByLabelText('Add to expected to listen');
        const offered = () => within(presets()).getAllByRole('option').map(o => o.getAttribute('value'));
        // Every preset has something to pick from: the units, the roles, the nets read's permission choices.
        seed(undefined, {}, ['operations:view']);
        render(<CommsNetsEditor />);
        open('Tac 1');
        expect(offered()).toEqual(['everyone', 'on_duty', 'unit', 'permission', 'role']);
        cleanup();
        // A nets read without choices: no permission preset, whatever the roles slice holds.
        seed();
        render(<CommsNetsEditor />);
        open('Tac 1');
        expect(offered()).toEqual(['everyone', 'on_duty', 'unit', 'role']);
        cleanup();
        // No roles slice (a radio:manage viewer without admin:access): no role preset.
        h.roles = [];
        render(<CommsNetsEditor />);
        open('Tac 1');
        expect(offered()).toEqual(['everyone', 'on_duty', 'unit']);
        cleanup();
        h.units = [];
        render(<CommsNetsEditor />);
        open('Tac 1');
        expect(offered()).toEqual(['everyone', 'on_duty']);
    });

    it('the permission preset is offered from the wire field alone: the roles slice as it ships has no grants to derive it from', () => {
        // lib/db.ts's roles read (id, organization_id, name, description, is_system) — never permissions.
        h.roles = [{ id: 3, name: 'Wing Lead', description: 'Leads a wing', is_system: false }, { id: 4, name: 'Admin', is_system: true }];
        seed(undefined, {}, ['fleet:view']);
        render(<CommsNetsEditor />);
        open('Tac 1');
        const hearList = within(dialog()).getByTestId('access-hear');
        fireEvent.change(within(hearList).getByLabelText('Add to expected to listen'), { target: { value: 'permission' } });
        expect(within(within(hearList).getByLabelText('Permission')).getAllByRole('option').map(o => o.getAttribute('value'))).toEqual(['', 'fleet:view']);
        fireEvent.change(within(hearList).getByLabelText('Permission'), { target: { value: 'fleet:view' } });
        fireEvent.click(within(hearList).getByRole('button', { name: 'Add' }));
        expect(within(within(hearList).getByRole('list')).getByText('fleet:view')).toBeInTheDocument();
    });

    it('a create whose details were not saved says so, and the dialog closes (a retry would make a second net)', async () => {
        w.createCommsNet.mockResolvedValueOnce({ detailsSaved: false });
        render(<CommsNetsEditor />);
        fireEvent.click(screen.getByRole('button', { name: 'New net' }));
        fireEvent.change(within(dialog()).getByLabelText(/^Name/), { target: { value: 'Rescue 1' } });
        await act(async () => { fireEvent.click(within(dialog()).getByRole('button', { name: 'Create net' })); });
        expect(h.addToast).toHaveBeenCalledWith('Created Rescue 1', null, '', {
            variant: 'warning',
            description: 'The net was made, but its purpose and in-game details were not saved. Edit the net to add them.',
        });
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('a create saved whole says nothing: its row in the list is the answer', async () => {
        render(<CommsNetsEditor />);
        fireEvent.click(screen.getByRole('button', { name: 'New net' }));
        fireEvent.change(within(dialog()).getByLabelText(/^Name/), { target: { value: 'Rescue 1' } });
        await act(async () => { fireEvent.click(within(dialog()).getByRole('button', { name: 'Create net' })); });
        expect(w.createCommsNet).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(h.addToast).not.toHaveBeenCalled();
    });
});

describe('the rows (1c)', () => {
    it('a standing row carries its purpose in the second line only where the Purpose column is hidden, and says when it is Discord bound', () => {
        seed([{ ...DISPATCH, discordChannelId: '123456789012345678' }, TAC1, WING, { ...UNIT, purpose: 'Recovery runs' }]);
        render(<CommsNetsEditor />);
        const row = screen.getByText('Dispatch').closest('[role="row"]') as HTMLElement;
        expect(within(row).getByTestId('net-subtitle')).toHaveTextContent(/^Discord bound · Everyone on shift$/);
        expect(within(row).getByTestId('net-subtitle-purpose')).toHaveClass('lg:hidden');
        // The unit table shows Purpose at every width: never doubled in the second line.
        const units = screen.getByTestId('unit-nets');
        expect(within(units).getByText('Recovery runs')).toBeInTheDocument();
        expect(within(units).queryByTestId('net-subtitle-purpose')).toBeNull();
        expect(within(units).getByTestId('net-subtitle')).toHaveTextContent(/^shown as SQD-2ND on the radio$/);
        // No other line: the purpose alone, no leading separator.
        const wingPurpose = { ...WING, purpose: 'Wing ops' };
        cleanup();
        seed([DISPATCH, TAC1, wingPurpose, UNIT]);
        render(<CommsNetsEditor />);
        expect(within(screen.getByText('Wing TS').closest('[role="row"]') as HTMLElement).getByTestId('net-subtitle')).toHaveTextContent(/^Wing ops$/);
    });

    it('the unit-nets intro states the way to switch a unit\'s net for who reads it', () => {
        render(<CommsNetsEditor />);
        expect(screen.getByTestId('unit-nets-intro')).toHaveTextContent('Listed by unit. Someone who manages units switches a unit\'s net on or off in Admin console › Structure › Units.');
        cleanup();
        h.perms = ['radio:manage', 'admin:access', 'admin:config:units'];
        render(<CommsNetsEditor />);
        expect(screen.getByTestId('unit-nets-intro')).toHaveTextContent('Listed by unit. A unit\'s net is switched on or off in Admin console › Structure › Units.');
    });
});

describe('an unusable legacy channel (its id reads as a unit or request room)', () => {
    const LEGACY = net({ key: 'channel:unit-1', name: 'Unit 1', channelSlug: 'unit-1', sortOrder: 5, unusable: true });

    it('is listed last with its reason, outside the order, and opens only to its delete', async () => {
        seed([DISPATCH, TAC1, WING, LEGACY, UNIT]);
        render(<CommsNetsEditor />);
        expect(standingOrder()).toEqual(['Dispatch', 'Tac 1', 'Wing TS', 'Unit 1']);
        const row = screen.getByText('Unit 1').closest('[role="row"]') as HTMLElement;
        expect(within(row).getByTestId('unusable-chip')).toHaveTextContent('Can\'t be used');
        expect(within(row).getByTestId('net-subtitle')).toHaveTextContent('Can\'t be used: its id reads as a unit or request room. Delete it and make a new one.');
        expect(within(row).queryByTestId('drag-handle')).toBeNull();
        expect(within(row).queryAllByRole('button')).toHaveLength(0);
        // The last net in the order has no "down" onto it.
        expect(screen.queryByRole('button', { name: 'Move Wing TS down' })).toBeNull();

        fireEvent.click(row);
        expect(screen.queryByTestId('edit-net')).toBeNull();
        const d = screen.getByTestId('delete-net');
        expect(d).toHaveTextContent('Can\'t be used: its id reads as a unit or request room. Delete it and make a new one.');
        await act(async () => { fireEvent.click(within(d).getByRole('button', { name: 'Delete net' })); });
        expect(w.deleteCommsNet).toHaveBeenCalledWith({ key: 'channel:unit-1' });
    });

    it('a reorder never carries it', async () => {
        seed([DISPATCH, TAC1, WING, LEGACY, UNIT]);
        render(<CommsNetsEditor />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Move Tac 1 up' })); });
        expect(w.reorderCommsNets).toHaveBeenCalledWith({ keys: ['channel:tac-1', 'channel:dispatch', TS_KEY] });
    });

    it('a start net or a linked unit still stops its delete, with the way out', () => {
        seed([DISPATCH, TAC1, { ...LEGACY, isStartNet: true }, UNIT]);
        render(<CommsNetsEditor />);
        fireEvent.click(screen.getByText('Unit 1').closest('[role="row"]') as HTMLElement);
        expect(screen.getByTestId('delete-net-refused')).toHaveTextContent('People start on this net. Make another LiveKit net the start net first.');
    });

    it('a unit linked to it "uses" it by name, as the dock opens it — never "shown as SQD-… on the radio"', () => {
        seed([DISPATCH, TAC1, WING, LEGACY, UNIT]);
        h.units = [{ id: 7, name: '2nd Recovery', linkedChannelId: 'unit-1' }];
        render(<CommsNetsEditor />);
        expect(within(screen.getByTestId('unit-nets')).getByTestId('net-subtitle')).toHaveTextContent(/^uses Unit 1$/);
        expect(screen.queryByText(/SQD-/)).toBeNull();
        open('2nd Recovery');
        expect(within(dialog()).getByTestId('unit-name-note')).not.toHaveTextContent(/SQD-/);
        expect(within(dialog()).getByTestId('net-uses')).toHaveTextContent('This unit is linked to Unit 1, so its members\' radios open on Unit 1.');
    });
});

describe('focus after a delete', () => {
    const OPEN_DISPATCH = { ...DISPATCH, isStartNet: false };
    const rowOf = (name: string) => screen.getByText(name).closest('[role="row"]') as HTMLElement;
    /** Tac 1's row has the focus, its dialog is open, and its delete is confirmed. */
    const deleteTac = async () => {
        render(<CommsNetsEditor />);
        rowOf('Tac 1').focus();
        fireEvent.click(rowOf('Tac 1'));
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Delete net' }));
        await act(async () => { fireEvent.click(within(screen.getByTestId('delete-net')).getByRole('button', { name: 'Delete net' })); });
    };

    beforeEach(() => {
        seed([OPEN_DISPATCH, TAC1, WING, UNIT]);
        h.units = [];
    });

    it('the nets read lands, and renders, while the write is still out: the focus moves then, onto the row that took its place', async () => {
        let finish: () => void = () => undefined;
        w.deleteCommsNet.mockImplementationOnce(() => {
            // DataContext: the small nets read lands first; the write resolves only once `main` has too.
            land([OPEN_DISPATCH, WING, UNIT]);
            return new Promise<void>((r) => { finish = r; });
        });
        await deleteTac();
        expect(screen.queryByText('Tac 1')).toBeNull();
        expect(document.activeElement).toBe(rowOf('Wing TS'));
        await act(async () => { finish(); });
        expect(document.activeElement).toBe(rowOf('Wing TS'));
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('`main` lands last (a second render, then the write resolves): the focus stays, and a later move keeps its own focus', async () => {
        let finish: () => void = () => undefined;
        w.deleteCommsNet.mockImplementationOnce(() => {
            land([OPEN_DISPATCH, WING, UNIT]);
            return new Promise<void>((r) => { finish = r; });
        });
        await deleteTac();
        expect(document.activeElement).toBe(rowOf('Wing TS'));
        // `main` lands: the editor renders again with the same nets.
        await act(async () => { land([OPEN_DISPATCH, WING, UNIT]); });
        await act(async () => { finish(); });
        expect(document.activeElement).toBe(rowOf('Wing TS'));
        // Nothing is left armed: the next move's focus is the move's own (its write still out).
        w.reorderCommsNets.mockImplementationOnce(() => new Promise<void>(() => undefined));
        const down = screen.getByRole('button', { name: 'Move Dispatch down' });
        down.focus();
        await act(async () => { fireEvent.click(down); });
        expect(screen.getByRole('button', { name: 'Move Dispatch up' })).toHaveFocus();
    });

    it('the list lands only as the write resolves: the same row takes the focus', async () => {
        w.deleteCommsNet.mockImplementationOnce(async () => { land([OPEN_DISPATCH, WING, UNIT]); });
        await deleteTac();
        expect(screen.queryByText('Tac 1')).toBeNull();
        expect(document.activeElement).toBe(rowOf('Wing TS'));
    });

    it('a refused delete leaves nothing armed: when the net goes later (someone else deletes it), the focus is not moved', async () => {
        w.deleteCommsNet.mockRejectedValueOnce(Object.assign(new Error('In use (ref: r-6)'), {
            code: 'NET_IN_USE', body: { message: 'In use', startNet: false, linkedUnits: 1 },
        }));
        await deleteTac();
        expect(screen.getByTestId('delete-net-refused')).toBeInTheDocument();
        const closers = within(screen.getByTestId('delete-net-refused')).getAllByRole('button', { name: 'Close' });
        fireEvent.click(closers[closers.length - 1]);
        expect(screen.queryByTestId('delete-net-refused')).toBeNull();
        const down = screen.getByRole('button', { name: 'Move Dispatch down' });
        down.focus();
        await act(async () => { land([OPEN_DISPATCH, WING, UNIT]); });
        expect(screen.queryByText('Tac 1')).toBeNull();
        expect(down).toHaveFocus();
    });

    it('a refused delete is disarmed at once: the net going by someone else\'s hand while the refusal is open is not this viewer\'s delete', async () => {
        w.deleteCommsNet.mockRejectedValueOnce(Object.assign(new Error('In use (ref: r-7)'), {
            code: 'NET_IN_USE', body: { message: 'In use', startNet: false, linkedUnits: 1 },
        }));
        await deleteTac();
        expect(screen.getByTestId('delete-net-refused')).toBeInTheDocument();
        // Another manager unlinks and deletes it; this viewer's list re-reads while the refusal is still up.
        await act(async () => { land([OPEN_DISPATCH, WING, UNIT]); });
        expect(screen.queryByTestId('delete-net-refused')).toBeNull();
        expect(document.activeElement).not.toBe(rowOf('Wing TS'));
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('the write went through but its re-read did not land: the focus stays where the dialog left it, and nothing is left armed', async () => {
        // DataContext's re-read failed (it keeps the old list and says so); the net is still listed.
        await deleteTac();
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(document.activeElement).toBe(rowOf('Tac 1'));
        // The next refresh lands without it: that is not the moment to move anyone's focus.
        const down = screen.getByRole('button', { name: 'Move Dispatch down' });
        down.focus();
        await act(async () => { land([OPEN_DISPATCH, WING, UNIT]); });
        expect(down).toHaveFocus();
    });

    it('the last row gives it to the row above; an empty list to "New net"', async () => {
        seed([WING]);
        w.deleteCommsNet.mockImplementationOnce(async () => { land([]); });
        render(<CommsNetsEditor />);
        fireEvent.click(rowOf('Wing TS'));
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Delete net' }));
        await act(async () => { fireEvent.click(within(screen.getByTestId('delete-net')).getByRole('button', { name: 'Delete net' })); });
        expect(screen.getByRole('button', { name: 'New net' })).toHaveFocus();
        expect(model.neighbourKey(['channel:a', 'channel:b', 'channel:c'], 'channel:c')).toBe('channel:b');
        expect(model.neighbourKey(['channel:a', 'channel:b', 'channel:c'], 'channel:a')).toBe('channel:b');
        expect(model.neighbourKey(['channel:a'], 'channel:a')).toBeNull();
    });
});

// ── The pure half ────────────────────────────────────────────────────────────────────────────────

describe('commsNetsModel', () => {
    it('landCommsNets keeps well-formed rows only and never trusts a malformed meta', () => {
        const landed = model.landCommsNets({
            commsNets: {
                nets: [DISPATCH, { ...TAC1, carrier: 'we_do' }, { ...WING, scope: 'galaxy' }, { ...UNIT, key: 'unit:0' }, { ...DISPATCH, name: 7 }, null],
                meta: { cap: 1000, returned: 1, saturated: 'no', oldestIncludedAt: null },
            },
        });
        expect(landed?.nets.map(n => n.key)).toEqual(['channel:dispatch']);
        expect(landed?.meta).toBeNull();
        expect(model.landCommsNets({ commsNets: { nets: 'x' } })).toBeNull();
        expect(model.landCommsNets({ nets: [] })).toBeNull();
        expect(model.landCommsNets(null)).toBeNull();
    });

    it('landCommsNets keeps a legacy channel only on the server\'s unusable flag, as a standing LiveKit row', () => {
        const legacy = { ...DISPATCH, key: 'channel:unit-1' as const, name: 'Unit 1', channelSlug: 'unit-1', isStartNet: false };
        const landed = model.landCommsNets({
            commsNets: {
                nets: [
                    { ...legacy, unusable: true },
                    { ...legacy, key: 'channel:req-desk', unusable: true },
                    { ...legacy, key: 'channel:bad"id', unusable: true },
                    // Unflagged, the key does not parse: dropped.
                    { ...legacy, key: 'channel:unit-2' },
                    // Flagged, but not a standing LiveKit channel row: dropped.
                    { ...legacy, key: 'channel:unit-3', unusable: true, scope: 'unit' },
                    { ...legacy, key: 'channel:unit-4', unusable: true, carrier: 'teamspeak' },
                    { ...legacy, key: 'unit:unit-5', unusable: true },
                    { ...legacy, key: 'channel:', unusable: true },
                    { ...legacy, key: `channel:${'x'.repeat(501)}`, unusable: true },
                ],
                meta: null,
            },
        });
        expect(landed?.nets.map(n => n.key)).toEqual(['channel:unit-1', 'channel:req-desk', 'channel:bad"id']);
        expect(model.unusableWords({ ...legacy, unusable: true })).toBe('Can\'t be used: its id reads as a unit or request room. Delete it and make a new one.');
        expect(model.unusableWords({ ...legacy, key: 'channel:bad"id', channelSlug: 'bad"id', unusable: true }))
            .toBe('Can\'t be used: its id has a character a net can\'t use. Delete it and make a new one.');
    });

    it('landCommsNets lands the permission choices: names in the rule\'s shape, each once, sorted, never the any-session one', () => {
        const landed = model.landCommsNets({
            commsNets: {
                nets: [DISPATCH],
                meta: null,
                permissionChoices: ['radio:manage', 'operations:view', 'user:manage:self', 'operations:view', 'NOT VALID', `a:${'b'.repeat(70)}`, 7, null, 'fleet:view'],
            },
        });
        expect(landed?.permissionChoices).toEqual(['fleet:view', 'operations:view', 'radio:manage']);
        // No choices on the wire (or not a list): none, and the preset hides — the list itself still lands.
        expect(model.landCommsNets({ commsNets: { nets: [DISPATCH], meta: null } })?.permissionChoices).toEqual([]);
        expect(model.landCommsNets({ commsNets: { nets: [DISPATCH], meta: null, permissionChoices: 'radio:manage' } })?.permissionChoices).toEqual([]);
        expect(model.landPermissionChoices(['b:c', 'a:b'])).toEqual(['a:b', 'b:c']);
    });

    it('the console\'s move toast and its live-room label went with the console: the Dispatch board says a move\'s answer', () => {
        expect(model).not.toHaveProperty('moveRefusalToast');
        expect(model).not.toHaveProperty('liveRoomLabel');
    });

    it('reorderKeys: a move, a drop onto a row, clamping, and no-ops', () => {
        const k = ['channel:a', 'channel:b', 'channel:c'] as const;
        expect(model.reorderKeys(k, 'channel:b', 0)).toEqual(['channel:b', 'channel:a', 'channel:c']);
        expect(model.reorderKeys(k, 'channel:a', 2)).toEqual(['channel:b', 'channel:c', 'channel:a']);
        expect(model.reorderKeys(k, 'channel:c', -5)).toEqual(['channel:c', 'channel:a', 'channel:b']);
        expect(model.reorderKeys(k, 'channel:b', 1)).toBeNull();
        expect(model.reorderKeys(k, 'channel:z', 0)).toBeNull();
        expect(model.reorderKeys(['channel:a'], 'channel:a', 0)).toBeNull();
    });

    it('netSubtitle: 1c\'s grammar, no scope word, the Discord binding, and the radio\'s name only where the radio shows it', () => {
        expect(model.netSubtitle(TAC1)).toBe('freq 122.8 · callsign DUSTOFF');
        expect(model.netSubtitle({ ...TAC1, discordChannelId: '123456789012345678' })).toBe('freq 122.8 · callsign DUSTOFF · Discord bound');
        expect(model.netSubtitle(UNIT)).toBe('shown as SQD-2ND on the radio');
        // A linked unit's members open on the standing net: no SQD name is shown anywhere, so none is claimed.
        expect(model.netSubtitle(UNIT, 'Dispatch')).toBe('uses Dispatch');
        // The dock's own derivation from the unit's CURRENT name, never a stored copy.
        expect(model.netSubtitle({ ...UNIT, legacyName: 'SQD-OLD' })).toBe('shown as SQD-2ND on the radio');
        expect(model.netSubtitle(WING)).toBe('');
    });

    it('draftProblems: the bounds 011 holds, in words', () => {
        const d = { ...model.EMPTY_DRAFT, name: ' ', port: '0', url: 'https://192.168.0.1/x', discordChannelId: '123', address: 'a b' };
        const p = model.draftProblems(d, ['port', 'url', 'discordChannelId', 'address'], true);
        expect(p).toEqual({
            name: 'Give it a name.',
            port: 'A port is a number from 1 to 65535.',
            url: 'Use an https:// link to a public site.',
            discordChannelId: 'A Discord channel ID is 17 to 20 digits.',
            address: 'An address has no spaces.',
        });
        expect(model.draftProblems({ ...model.EMPTY_DRAFT, name: 'x'.repeat(61) }, [], true).name).toBe('Keep it to 60 characters.');
        // A field the form does not show is not judged.
        expect(model.draftProblems({ ...model.EMPTY_DRAFT, port: 'nope' }, [], false)).toEqual({});
    });

    it('patchFrom: only changes, trimmed, an emptied field null, a port a number, a name only when renamable', () => {
        const initial = model.draftOf(WING);
        const draft = { ...initial, name: 'Wing', purpose: '  Ops  ', port: '10011', address: '' };
        expect(model.patchFrom(initial, draft, model.fieldsFor('teamspeak'), true))
            .toEqual({ name: 'Wing', purpose: 'Ops', port: 10011, address: null });
        expect(model.patchFrom(initial, draft, model.fieldsFor('teamspeak'), false))
            .toEqual({ purpose: 'Ops', port: 10011, address: null });
        expect(model.patchFrom(initial, initial, model.fieldsFor('teamspeak'), true)).toEqual({});
    });

    it('blockerLines: the start net and the linked units, each with a way out the reader can take', () => {
        const unitsManager = { canEditUnits: true, otherLiveKitNets: 1 };
        const commsOnly = { canEditUnits: false, otherLiveKitNets: 0 };
        expect(model.blockerLines(model.deleteBlockersOf(DISPATCH, UNITS), unitsManager)).toEqual([
            'People start on this net. Make another LiveKit net the start net first.',
        ]);
        expect(model.blockerLines(model.deleteBlockersOf(DISPATCH, UNITS), commsOnly)).toEqual([
            'People start on this net. Make a new LiveKit net and make it the start net first.',
        ]);
        const many = ['A', 'B', 'C', 'D', 'E'].map((name, i) => ({ id: i + 20, name, linkedChannelId: 'tac-1' }));
        expect(model.blockerLines(model.deleteBlockersOf(TAC1, many), unitsManager)).toEqual([
            '5 units use this as their unit net: A, B, C and 2 more. Change their linked channel in Admin console › Structure › Units first.',
        ]);
        expect(model.blockerLines(model.deleteBlockersOf(TAC1, many), commsOnly)).toEqual([
            '5 units use this as their unit net: A, B, C and 2 more. Someone who manages units can unlink them in Admin console › Structure › Units.',
        ]);
        expect(model.isBlocked(model.deleteBlockersOf(WING, UNITS))).toBe(false);
        // Counted only (the server's refusal names no unit): the count, never a made-up name.
        expect(model.blockerLines({ startNet: false, linkedUnits: 1, linkedUnitNames: [] }, commsOnly)).toEqual([
            'A unit uses this as its unit net. Someone who manages units can unlink it in Admin console › Structure › Units.',
        ]);
        expect(model.blockerLines({ startNet: false, linkedUnits: 3, linkedUnitNames: [] }, unitsManager)).toEqual([
            '3 units use this as their unit net. Change their linked channel in Admin console › Structure › Units first.',
        ]);
    });

    it('inUseBlockersOf: the server\'s NET_IN_USE counts, or null (then its own sentence is shown)', () => {
        const refusal = (body: Record<string, unknown>, code = 'NET_IN_USE') => Object.assign(new Error('x (ref: r)'), { code, body: { message: 'x', ...body } });
        expect(model.inUseBlockersOf(refusal({ startNet: true, linkedUnits: 2 }))).toEqual({ startNet: true, linkedUnits: 2, linkedUnitNames: [] });
        expect(model.inUseBlockersOf(refusal({ startNet: false, linkedUnits: 1 }))).toEqual({ startNet: false, linkedUnits: 1, linkedUnitNames: [] });
        for (const bad of [
            refusal({}), refusal({ startNet: 'yes', linkedUnits: 1 }), refusal({ startNet: false, linkedUnits: -1 }),
            refusal({ startNet: false, linkedUnits: 1.5 }), refusal({ startNet: false, linkedUnits: '2' }),
            // Says nothing blocks: nothing to word.
            refusal({ startNet: false, linkedUnits: 0 }),
            // Another code, or no body.
            refusal({ startNet: true, linkedUnits: 1 }, 'STALE_LIST'), new Error('NET_IN_USE'), null,
        ]) expect(model.inUseBlockersOf(bad)).toBeNull();
    });

    it('listsToReload: the refused list and every list without an unsent change', () => {
        expect(model.listsToReload('hear', { hear: true, speak: true })).toEqual(['hear']);
        expect(model.listsToReload('hear', { hear: true, speak: false })).toEqual(['hear', 'speak']);
        expect(model.listsToReload('speak', { hear: false, speak: true })).toEqual(['hear', 'speak']);
    });

    it('refusalOf: a renderable refusal in the server\'s words; anything else keeps its reference', () => {
        expect(model.refusalOf(Object.assign(new Error('In use (ref: r)'), { code: 'NET_IN_USE', body: { message: 'In use' } })))
            .toEqual({ code: 'NET_IN_USE', message: 'In use' });
        expect(model.refusalOf(new Error('Boom (ref: r)'))).toEqual({ code: null, message: 'Boom (ref: r)' });
        expect(model.refusalOf('nope')).toEqual({ code: null, message: 'Try again.' });
    });

    it('a LiveKit identity is a member id or nothing', () => {
        expect(model.memberIdOf('42')).toBe(42);
        for (const bad of ['0', '042', '-1', '4.2', 'guest-4', '2147483648', '']) expect(model.memberIdOf(bad)).toBeNull();
    });

    it('Comms has one section now: nothing reads the remembered one, and Admin › Radio\'s write still lands, never throwing', () => {
        localStorage.clear();
        model.rememberCommsSection('nets');
        expect(localStorage.getItem(model.COMMS_SECTION_KEY)).toBe(JSON.stringify('nets'));
        expect(model).not.toHaveProperty('sectionFromStorage');
        expect(model).not.toHaveProperty('isCommsSection');
        localStorage.clear();
    });

    it('carrierSentence reads the grid, never "we do"', () => {
        expect(model.carrierSentence('livekit')).toBe("Voice runs on the org's LiveKit server.");
        expect(model.carrierSentence('discord_text')).toBe('A Discord text channel. This net keeps the link to it.');
        expect(model.carrierSentence('mumble')).toMatch(/can't see inside this one/);
        for (const g of model.CARRIER_GROUPS) for (const c of g.carriers) expect(model.carrierSentence(c)).not.toMatch(/we do|our carrier/i);
    });
});

// 1g "Who may hear it" reads the Discord role map, which is the Discord page's: the editor hands the form its reader only for a
// holder, so a comms manager without it never sees the block and the map is never asked for.
describe('"Who may hear it" follows admin:config:discord', () => {
    const BOUND = { ...TAC1, discordChannelId: '123456789012345678' };

    it('a comms manager without admin:config:discord: the channel is shown, the block is not drawn, the role map is never read', async () => {
        seed([DISPATCH, BOUND, WING, UNIT]);
        render(<CommsNetsEditor />);
        await act(async () => { open('Tac 1'); });
        expect(within(dialog()).getByTestId('net-channel')).toBeInTheDocument();
        expect(screen.queryByTestId('net-who-hears')).toBeNull();
        expect(w.readNetDiscordRoles).not.toHaveBeenCalled();
    });

    it('with admin:config:discord as well: the block is drawn and reads this net', async () => {
        h.perms = ['radio:manage', 'admin:config:discord'];
        seed([DISPATCH, BOUND, WING, UNIT]);
        render(<CommsNetsEditor />);
        await act(async () => { open('Tac 1'); });
        expect(within(dialog()).getByTestId('net-who-hears')).toBeInTheDocument();
        expect(w.readNetDiscordRoles).toHaveBeenCalledWith(BOUND.key);
    });
});
