import React from 'react';
import { describe, it, expect, vi, afterEach, beforeAll, beforeEach } from 'vitest';
import { render, screen, cleanup, act } from '@testing-library/react';
import type { HydratedOperation, OperationBoardElement } from '../types';
import { lastLive } from './helpers/fakeLiveClient';
import { LIVE_NOT_FOUND_WORDS } from '../lib/liveWire';

// =============================================================================
// The tactical board reads its deltas on its own stream, GET /api/live/board/<op>, through the live client, while it is on
// screen.
// =============================================================================

vi.mock('react-konva', () => {
    const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
    const Nothing = () => null;
    const Group = ({ id, children }: { id?: string; children?: React.ReactNode }) => <div data-testid={id}>{children}</div>;
    return { Stage: Pass, Layer: Pass, Group, Rect: Nothing, Circle: Nothing, Line: Nothing, Text: Nothing, Transformer: Nothing };
});
vi.mock('konva', () => ({ default: {} }));

const rt = vi.hoisted(() => ({ channels: [] as unknown[], health: [] as unknown[] }));
vi.mock('../lib/liveClient', async (orig) => (await import('./helpers/fakeLiveClient')).fakeLiveModule(await orig(), rt));
vi.mock('../lib/realtimeHealth', () => ({ reportRealtimeHealth: (r: unknown) => { rt.health.push(r); } }));
const told = vi.hoisted(() => vi.fn());
vi.mock('../services/apiService', () => ({ default: { tellStandingLost: told } }));

const rpcAction = vi.fn(async () => undefined);
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction }) }));

const { default: TacticalBoard, BOARD_LIVE_ENDED_WORDS } = await import('../components/views/operations/board/TacticalBoard');

beforeAll(() => {
    if (!('ResizeObserver' in globalThis)) {
        (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
    }
});
beforeEach(() => { rt.channels = []; rt.health = []; rpcAction.mockClear(); });
afterEach(() => { cleanup(); });

const OP = '4b71c9e2-5a3d-4c11-9b7e-0f3a2d1c5e88';
const OTHER = '9c0e1d2f-3a4b-4c5d-8e6f-7a8b9c0d1e2f';
const mark = { id: 7, operationId: OP, elementType: 'waypoint', label: 'Rally', posX: 100, posY: 100, rotation: 0, color: '#f59e0b', data: {}, layer: 0, sortOrder: 0 } as unknown as OperationBoardElement;
const opOf = (id: string) => ({ id, name: 'Lantern', boardElements: [mark] }) as unknown as HydratedOperation;

describe('the board opens its own stream on our server', () => {
    it('on the board path for this operation, on the session cookie alone (no bearer, 16.0.6), stopping on 401, 403, 404 and 409; no channel is asked for', () => {
        render(<TacticalBoard operation={opOf(OP)} canManage={false} onRefresh={() => undefined} />);
        const live = lastLive(rt);
        expect(live.opts.path).toBe(`/api/live/board/${OP}`);
        expect(live.starts).toBe(1);
        expect(live.opts.headers).toBeUndefined();
        expect([...(live.opts.refusals ?? [])].sort()).toEqual([401, 403, 404, 409]);
        expect(live.handlers.has('board_element_update')).toBe(true);
        expect(rpcAction).not.toHaveBeenCalled();
    });

    it('closes when the board goes, and a new operation opens a new stream', () => {
        const { rerender, unmount } = render(<TacticalBoard operation={opOf(OP)} canManage={false} onRefresh={() => undefined} />);
        const first = lastLive(rt);
        rerender(<TacticalBoard operation={opOf(OTHER)} canManage={false} onRefresh={() => undefined} />);
        expect(first.stopped).toBe(true);
        const second = lastLive(rt);
        expect(second).not.toBe(first);
        expect(second.opts.path).toBe(`/api/live/board/${OTHER}`);
        unmount();
        expect(second.stopped).toBe(true);
    });

    it('a resync or a return re-reads the board, and so does a degraded round', () => {
        const onRefresh = vi.fn();
        render(<TacticalBoard operation={opOf(OP)} canManage={false} onRefresh={onRefresh} />);
        const live = lastLive(rt);
        live.opts.onRecover();
        expect(onRefresh).toHaveBeenCalledTimes(1);
        live.opts.onDegradedRead();
        expect(onRefresh).toHaveBeenCalledTimes(2);
    });

    it("its health reaches the beacon as the board's kind", () => {
        render(<TacticalBoard operation={opOf(OP)} canManage={false} onRefresh={() => undefined} />);
        lastLive(rt).opts.onHealth?.('STREAM_ERROR');
        expect(rt.health).toEqual([{ channel: 'board', status: 'STREAM_ERROR' }]);
    });
});

describe('a refused or removed viewer stops, and the board says so', () => {
    it("the door's refusal is said in its words", async () => {
        render(<TacticalBoard operation={opOf(OP)} canManage={false} onRefresh={() => undefined} />);
        expect(screen.queryByTestId('board-live-ended')).toBeNull();
        await act(async () => { lastLive(rt).opts.onSessionEnd('forbidden', 'Insufficient permissions'); });
        expect(screen.getByRole('status')).toHaveTextContent('Insufficient permissions');
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it("the door's bare 404 (a host that is no tenant, an id that is no id) is never printed: the board says its own words", async () => {
        render(<TacticalBoard operation={opOf(OP)} canManage={false} onRefresh={() => undefined} />);
        await act(async () => { lastLive(rt).opts.onSessionEnd('forbidden', LIVE_NOT_FOUND_WORDS); });
        expect(screen.getByTestId('board-live-ended')).toHaveTextContent(BOARD_LIVE_ENDED_WORDS);
        expect(screen.queryByText(LIVE_NOT_FOUND_WORDS)).toBeNull();
    });

    it('a viewer the server ends for access is told the board stopped', async () => {
        render(<TacticalBoard operation={opOf(OP)} canManage={false} onRefresh={() => undefined} />);
        await act(async () => { lastLive(rt).opts.onSessionEnd('access'); });
        expect(screen.getByTestId('board-live-ended')).toHaveTextContent(BOARD_LIVE_ENDED_WORDS);
    });

    it("a dead session says nothing here: the org stream settles it, and what the tab remembers goes now", async () => {
        told.mockClear();
        render(<TacticalBoard operation={opOf(OP)} canManage={false} onRefresh={() => undefined} />);
        for (const [i, why] of (['unauthorised', 'signed_out', 'revoked', 'expired'] as const).entries()) {
            await act(async () => { lastLive(rt).opts.onSessionEnd(why); });
            expect([why, told.mock.calls.length]).toEqual([why, i + 1]);
        }
        expect(screen.queryByTestId('board-live-ended')).toBeNull();
        // The board's own refusal says nothing of the session.
        for (const why of ['forbidden', 'access'] as const) await act(async () => { lastLive(rt).opts.onSessionEnd(why); });
        expect(told).toHaveBeenCalledTimes(4);
    });

    it('the words belong to the operation they were said for', async () => {
        const { rerender } = render(<TacticalBoard operation={opOf(OP)} canManage={false} onRefresh={() => undefined} />);
        await act(async () => { lastLive(rt).opts.onSessionEnd('access'); });
        expect(screen.getByTestId('board-live-ended')).toBeInTheDocument();
        rerender(<TacticalBoard operation={opOf(OTHER)} canManage={false} onRefresh={() => undefined} />);
        expect(screen.queryByTestId('board-live-ended')).toBeNull();
    });
});
