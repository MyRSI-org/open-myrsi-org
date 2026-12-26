import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act, screen, within, fireEvent } from '@testing-library/react';
import React from 'react';
import type { VoiceNet } from '../types';

// =============================================================================
// What the dock offers is what the SERVER lists for this member (`voice_nets`; the hear floor in bulk,
// lib/db/commsHear.ts), never a list the dock works out from the member's role or from the requests it happens to
// hold. Executed against the REAL widget over the REAL RadioContext.
//   - a Client is offered exactly what the server gives a Client (their own open requests' nets) — the dock adds
//     nothing and takes nothing away, whatever the role field says;
//   - the guessed names are gone (SQD-…, OPS-…): a net is shown by the name the server gives it;
//   - turning voice on joins the member's open request's net first, as the old dock's mission tune did.
// =============================================================================

const h = vi.hoisted(() => ({
    user: { id: 7, name: 'Cara', timezone: 'UTC', role: 'Client' as string },
    rpc: null as unknown as ReturnType<typeof vi.fn>,
    nets: null as unknown,
    setOpen: vi.fn(),
}));

vi.mock('livekit-client', async () => (await import('./fixtures/fakeLiveKit')).fakeLiveKitModule);
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: h.user }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ brandingConfig: {}, radioConfig: { configured: true, channelName: '' }, rpcAction: h.rpc, hydratedServiceRequests: [], operations: [] }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ radioConfig: { configured: true, channelName: '' } }) }));
vi.mock('../contexts/HIDPTTContext', () => ({
    useHIDPTT: () => ({
        isSupported: false, isPTTActive: false, pairedDeviceName: null, boundButtonLabel: null, isBinding: false, bindingPrompt: null,
        bindingError: null, bindGamepad: vi.fn(), bindHID: vi.fn(), cancelBinding: vi.fn(), unpair: vi.fn(),
    }),
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ isRadioOpen: true, setIsRadioOpen: h.setOpen }) }));
vi.mock('../services/apiService', () => ({
    default: { getStateSubset: async (subset: string) => (subset === 'voice_nets' ? { voiceNets: h.nets } : { voiceInbox: { moves: [], calls: [] } }) },
}));
vi.mock('../lib/audioCache', () => ({ playCachedSound: () => undefined }));
vi.mock('../lib/audio/micLevel', () => ({ attachMicLevelMeter: () => null }));

const { lk, FakeAudioContext } = await import('./fixtures/fakeLiveKit');
const { RadioProvider } = await import('../contexts/RadioContext');
// The carrier's code is here, as it is once the idle pass has warmed it.
await (await import('../lib/audio/livekit')).liveKit.load();
const RadioWidget = (await import('../components/ui/RadioWidget')).default;
const { preloadDockCode } = await import('../components/ui/radio/dockCode');
await preloadDockCode();
const { DOCK_WORDS } = await import('../lib/voiceDock');

const net = (over: Partial<VoiceNet> & Pick<VoiceNet, 'room' | 'name' | 'scope'>): VoiceNet => ({
    key: null, carrier: 'livekit', legacyName: null, purpose: null, frequency: null, callsign: null, address: null,
    port: null, url: null, discordChannelId: null, ...over,
});
const REQ_A = net({ room: 'radio-req-SR-AAAAAA', name: 'Request SR-AAAAAA', scope: 'request', requestId: 'SR-AAAAAA' });
const REQ_B = net({ room: 'radio-req-SR-BBBBBB', name: 'Request SR-BBBBBB', scope: 'request', requestId: 'SR-BBBBBB' });
const COMMAND = net({ key: 'channel:command', room: 'radio-command', name: 'Command', scope: 'standing' });
const UNIT = net({ key: 'unit:7', room: 'radio-unit-7', name: '2nd Recovery', scope: 'unit', unitId: 7, legacyName: 'SQD-2ND' });

const step = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const offered = () => screen.queryAllByTestId('joinable-net').map((li) => li.querySelector('span')?.textContent);

async function openDock() {
    render(<RadioProvider><RadioWidget /></RadioProvider>);
    await step();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: DOCK_WORDS.turnOn })); });
    await step();
}

beforeEach(() => {
    vi.useFakeTimers();
    lk.reset();
    localStorage.clear();
    (window as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
    (navigator as unknown as { sendBeacon: unknown }).sendBeacon = vi.fn(() => true);
    h.rpc = vi.fn(async (action: string, payload: Record<string, unknown>) => (action === 'radio:auth' ? { livekitToken: payload.roomName, url: 'wss://livekit.test' } : {}));
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    delete (window as unknown as { AudioContext?: unknown }).AudioContext;
});

describe('the dock offers what voice_nets lists — no role gate', () => {
    it('a Client: their own open requests\' nets, the first one joined on Turn on, the other offered', async () => {
        h.user = { id: 7, name: 'Cara', timezone: 'UTC', role: 'Client' };
        h.nets = { nets: [REQ_A, REQ_B], startRoom: null, leadsUnitIds: [] };
        await openDock();
        expect(screen.getAllByTestId('net-row').map((r) => r.getAttribute('data-room'))).toEqual([REQ_A.room]);
        fireEvent.click(screen.getByTestId('add-net'));
        expect(offered()).toEqual(['Request SR-BBBBBB']);
        expect(screen.queryByText('Command')).toBeNull();
    });

    it('the role field decides nothing: the same list for a "Client"-named role and a member, when the server lists it', async () => {
        h.nets = { nets: [COMMAND, UNIT, REQ_A], startRoom: 'radio-command', leadsUnitIds: [] };
        const seen: Array<Array<string | null | undefined>> = [];
        for (const role of ['Client', 'Member', 'Admin']) {
            h.user = { id: 7, name: 'Cara', timezone: 'UTC', role };
            await openDock();
            fireEvent.click(screen.getByTestId('add-net'));
            seen.push([...screen.getAllByTestId('net-row').map((r) => r.getAttribute('data-room')), ...offered()]);
            cleanup();
            lk.reset();
            localStorage.clear();
        }
        expect(seen[0]).toEqual(seen[1]);
        expect(seen[1]).toEqual(seen[2]);
        // The request's net first (the old dock's mission tune), then what else the server listed.
        expect(seen[0]).toEqual([REQ_A.room, 'Command', '2nd Recovery']);
    });

    it('nets are shown by the server\'s names, never a guessed SQD- / OPS- name', async () => {
        h.user = { id: 7, name: 'Rex', timezone: 'UTC', role: 'Member' };
        h.nets = { nets: [UNIT, REQ_A], startRoom: null, leadsUnitIds: [] };
        await openDock();
        fireEvent.click(screen.getByTestId('add-net'));
        const unit = screen.getAllByTestId('joinable-net')[0];
        expect(within(unit).getByText('2nd Recovery')).toBeInTheDocument();
        expect(unit).toHaveTextContent('Unit net · was SQD-2ND');
        expect(screen.queryByText(/^SQD-/)).toBeNull();
        expect(screen.queryByText(/^OPS-/)).toBeNull();
    });

    it('nothing listed: the dock says there is nothing to join yet', async () => {
        h.user = { id: 7, name: 'Cara', timezone: 'UTC', role: 'Client' };
        h.nets = { nets: [], startRoom: null, leadsUnitIds: [] };
        await openDock();
        expect(screen.getByText(DOCK_WORDS.noNets)).toBeInTheDocument();
        expect(lk.rooms).toEqual([]);
    });
});
