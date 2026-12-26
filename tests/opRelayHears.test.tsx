import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

// The relay's trailing call names no record, and the reads open on one hear it as theirs; the debrief's awards and a Fleet
// read (the operation's page; tests/opSeriesScreens.test.tsx; tests/fleetDiagramCanvas.test.tsx).

const h = vi.hoisted(() => ({ rpc: vi.fn(), subset: vi.fn() }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: h.subset } }));

const { useOperationAwards } = await import('../components/views/operations/debrief/useOperationAwards');
const { useFleetRead, FLEET_UPDATE_EVENT } = await import('../components/views/fleet/useFleetRead');
const { OPERATION_DETAIL_REFRESH_EVENT } = await import('../components/views/operations/debrief/debriefClient');

const Awards: React.FC = () => { const read = useOperationAwards('op-a', true); return <p data-testid="read">{read.status}</p>; };
const land = (raw: unknown) => raw as { n: number };
const Fleet: React.FC = () => { const { state } = useFleetRead('fleet_hull&id=7', land); return <p data-testid="read">{state.status}</p>; };
const relay = async (name: string, detail: unknown) => { await act(async () => { window.dispatchEvent(new CustomEvent(name, { detail })); await Promise.resolve(); }); };

beforeEach(() => {
    h.rpc.mockReset().mockResolvedValue({ nominations: [] });
    h.subset.mockReset().mockResolvedValue({ n: 1 });
});
afterEach(cleanup);

describe('the debrief\'s awards', () => {
    it('read again on their own operation\'s signal and on one that names none, never on another\'s', async () => {
        await act(async () => { render(<Awards />); });
        expect(screen.getByTestId('read')).toHaveTextContent('ok');
        expect(h.rpc).toHaveBeenCalledTimes(1);
        await relay(OPERATION_DETAIL_REFRESH_EVENT, { operationId: 'op-b' });
        expect(h.rpc).toHaveBeenCalledTimes(1);
        await relay(OPERATION_DETAIL_REFRESH_EVENT, { operationId: 'op-a' });
        expect(h.rpc).toHaveBeenCalledTimes(2);
        await relay(OPERATION_DETAIL_REFRESH_EVENT, {});
        expect(h.rpc).toHaveBeenCalledTimes(3);
        expect(h.rpc).toHaveBeenLastCalledWith('operation:get_awards', { operationId: 'op-a' });
    });
});

describe('a Fleet read', () => {
    it('reads again on a relay that names nothing, as on any hull\'s', async () => {
        await act(async () => { render(<Fleet />); });
        const start = h.subset.mock.calls.length;
        await relay(FLEET_UPDATE_EVENT, { userShipId: 9 });
        await relay(FLEET_UPDATE_EVENT, {});
        expect(h.subset.mock.calls.length).toBe(start + 2);
    });
});
