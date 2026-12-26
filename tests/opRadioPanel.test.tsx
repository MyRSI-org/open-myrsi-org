import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { OperationStatus } from '../types';
import { roomForOperation } from '../lib/commsNets';
import { thresher } from './fixtures/opShellFixtures';

// =============================================================================
// The op page's radio (OpRadioPanel) on the dock's room set
// =============================================================================
// Talk on it (the op net becomes the hot one), Listen (it joins the set), Leave (that one net goes). It
// never shuts the dock and never touches another net the member is on; when the operation leaves
// Active the op net is dropped from the set — only it, only if it is there.

const h = vi.hoisted(() => ({
    nets: [] as Array<{ room: string; name: string; joining?: boolean }>,
    talkRoom: null as string | null,
    error: null as string | null,
    configured: true as boolean | undefined,
    talkOn: vi.fn(async () => undefined),
    listenTo: vi.fn(async () => undefined),
    stopListening: vi.fn(),
    // The dock's switches the old op radio reached for: never touched now.
    disconnect: vi.fn(),
    setRadioEnabled: vi.fn(),
}));

vi.mock('../contexts/RadioContext', () => ({
    useRadio: () => ({
        nets: h.nets, talkRoom: h.talkRoom, error: h.error,
        talkOn: h.talkOn, listenTo: h.listenTo, stopListening: h.stopListening, disconnect: h.disconnect, setRadioEnabled: h.setRadioEnabled,
    }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ radioConfig: { configured: h.configured } }) }));

const { default: OpRadioPanel } = await import('../components/views/operations/OpRadioPanel');
const { useOpNetDrop } = await import('../components/views/operations/useOpNetDrop');

/** The shell's use of the drop (OperationDetailView), without the shell: the hook on its own. */
function Dropper({ operation }: { operation: Parameters<typeof useOpNetDrop>[0] }) {
    useOpNetDrop(operation);
    return null;
}

const op = thresher();
const ROOM = roomForOperation(op.id);
const net = (room: string, name = 'A net', joining = false) => ({ room, name, joining, listen: 'on', pan: 'center', lowered: false });

beforeEach(() => {
    h.nets = [];
    h.talkRoom = null;
    h.error = null;
    h.configured = true;
    for (const f of [h.talkOn, h.listenTo, h.stopListening, h.disconnect, h.setRadioEnabled]) f.mockClear();
});
afterEach(() => {
    // The dock is never shut from the op page, whatever the test did.
    expect(h.disconnect).not.toHaveBeenCalled();
    expect(h.setRadioEnabled).not.toHaveBeenCalled();
    cleanup();
});

describe('the op net, while the operation is live', () => {
    it('is drawn only while live and only with an in-app line in the comms plan', () => {
        const { container } = render(<OpRadioPanel operation={thresher({ status: OperationStatus.Scheduled })} />);
        expect(container).toBeEmptyDOMElement();
        cleanup();
        const { container: c2 } = render(<OpRadioPanel operation={thresher({ commsPlan: [{ id: 'd', provider: 'discord_voice', purpose: 'Main' }] })} />);
        expect(c2).toBeEmptyDOMElement();
    });

    it('not on it: Talk on it makes it the hot net; Listen joins the set', async () => {
        render(<OpRadioPanel operation={op} />);
        expect(screen.getByTestId('op-radio-state')).toHaveTextContent('Not on it');
        fireEvent.click(screen.getByRole('button', { name: 'Talk on it' }));
        await waitFor(() => expect(h.talkOn).toHaveBeenCalledWith({ room: ROOM, name: 'OPS-THRESHER' }));
        fireEvent.click(screen.getByRole('button', { name: 'Listen' }));
        await waitFor(() => expect(h.listenTo).toHaveBeenCalledWith({ room: ROOM, name: 'OPS-THRESHER' }));
        expect(screen.queryByRole('button', { name: 'Leave' })).toBeNull();
    });

    it('listening (another net hot): Talk on it and Leave; Leave drops this net only', () => {
        h.nets = [net('radio-ops', 'Ops'), net(ROOM, 'OPS-THRESHER')];
        h.talkRoom = 'radio-ops';
        render(<OpRadioPanel operation={op} />);
        expect(screen.getByTestId('op-radio-state')).toHaveTextContent('Listening');
        expect(screen.queryByRole('button', { name: 'Listen' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
        expect(h.stopListening).toHaveBeenCalledTimes(1);
        expect(h.stopListening).toHaveBeenCalledWith(ROOM);
    });

    it('hot: no Talk on it, the push-to-talk speaks here', () => {
        h.nets = [net(ROOM, 'OPS-THRESHER')];
        h.talkRoom = ROOM;
        render(<OpRadioPanel operation={op} />);
        expect(screen.getByTestId('op-radio-state')).toHaveTextContent('Talking on it');
        expect(screen.queryByRole('button', { name: 'Talk on it' })).toBeNull();
        expect(screen.getByText('Your push-to-talk speaks here.')).toBeInTheDocument();
    });

    it('a refused join is said only after this panel asked, and only while the net is not in', async () => {
        h.error = "You can't join that net.";
        render(<OpRadioPanel operation={op} />);
        expect(screen.queryByRole('alert')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Talk on it' }));
        expect(await screen.findByRole('alert')).toHaveTextContent("You can't join that net.");
    });

    it('voice not set up for the org: says so, offers nothing', () => {
        h.configured = false;
        render(<OpRadioPanel operation={op} />);
        expect(screen.getByText("Voice isn't set up for this org.")).toBeInTheDocument();
        expect(screen.queryByRole('button')).toBeNull();
    });
});

describe('when the operation leaves Active (useOpNetDrop, mounted by the shell)', () => {
    it('the op net is dropped from the set — only it', () => {
        h.nets = [net('radio-ops', 'Ops'), net(ROOM, 'OPS-THRESHER')];
        h.talkRoom = 'radio-ops';
        const { rerender } = render(<Dropper operation={op} />);
        expect(h.stopListening).not.toHaveBeenCalled();
        rerender(<Dropper operation={{ ...op, status: OperationStatus.Concluded }} />);
        expect(h.stopListening).toHaveBeenCalledTimes(1);
        expect(h.stopListening).toHaveBeenCalledWith(ROOM);
    });

    it('the panel itself goes once the operation is not live', () => {
        h.nets = [net(ROOM, 'OPS-THRESHER')];
        const { rerender, container } = render(<OpRadioPanel operation={op} />);
        expect(screen.getByTestId('op-radio')).toBeInTheDocument();
        rerender(<OpRadioPanel operation={{ ...op, status: OperationStatus.Concluded }} />);
        expect(container).toBeEmptyDOMElement();
    });

    it('a net it was never on is not touched', () => {
        h.nets = [net('radio-ops', 'Ops')];
        h.talkRoom = 'radio-ops';
        const { rerender } = render(<Dropper operation={op} />);
        rerender(<Dropper operation={{ ...op, status: OperationStatus.Concluded }} />);
        expect(h.stopListening).not.toHaveBeenCalled();
    });

    it('an operation opened after it closed drops nothing', () => {
        h.nets = [net(ROOM, 'OPS-THRESHER')];
        render(<Dropper operation={{ ...op, status: OperationStatus.Concluded }} />);
        expect(h.stopListening).not.toHaveBeenCalled();
    });
});
