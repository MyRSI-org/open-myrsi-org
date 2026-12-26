import React from 'react';
import { describe, it, expect, vi, afterEach, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import type { HydratedOperation, OperationBoardElement } from '../types';
import { lastLive } from './helpers/fakeLiveClient';

// =============================================================================
// The tactical board's editing
// =============================================================================
// An editor places, moves, edits and deletes marks through the four RPCs; the change reaches other viewers on the
// board's own channel; a viewer who may not edit is shown no editing control (hidden, never greyed). A finger or a pen
// draws a zone, a line and a stroke as a mouse does: the stage listens to Konva's pointer events, which every input
// sends, where it listened to mouse events only (a touch screen got none, so dragging out a zone did nothing).

// Konva cannot draw in jsdom. The stand-in keeps Konva's split: a DOM pointer event reaches the stage's onPointer*
// handlers and a DOM mouse event its onMouse* ones (a touch sends pointer events and no mouse events but a tap's
// click), each handed a Konva-shaped event whose target is the stage. A mark is its group: Select is a click on it,
// and Drop ends a drag 40 to the right and 25 down (offered only where the group is draggable).
const stage = vi.hoisted(() => ({ pos: { x: 0, y: 0 } }));
vi.mock('react-konva', async () => {
    const R = await import('react');
    const api = { getPointerPosition: () => stage.pos, getStage: () => api, findOne: () => null };
    type H = ((e: unknown) => void) | undefined;
    const fwd = (h: H) => (e: React.PointerEvent | React.MouseEvent) => {
        stage.pos = { x: e.clientX, y: e.clientY };
        // On a mark, Konva names the mark as the target (the stage's own handlers then leave it alone).
        const onMark = (e.target as Element).closest('[data-konva-group]');
        h?.({ target: onMark ? { getStage: () => api } : api, evt: e.nativeEvent });
    };
    const Stage = ({ ref, ...p }: Record<string, H> & { children?: React.ReactNode; ref?: React.Ref<unknown> }) => {
        R.useImperativeHandle(ref, () => api);
        return (
            <div data-testid="stage"
                onClick={fwd(p.onClick)} onMouseDown={fwd(p.onMouseDown)} onMouseMove={fwd(p.onMouseMove)} onMouseUp={fwd(p.onMouseUp)}
                onPointerDown={fwd(p.onPointerDown)} onPointerMove={fwd(p.onPointerMove)} onPointerUp={fwd(p.onPointerUp)}>
                {p.children}
            </div>
        );
    };
    const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
    const Nothing = () => null;
    const Group = ({ id, x, y, draggable, onClick, onDragStart, onDragEnd, children }: {
        id?: string; x: number; y: number; draggable?: boolean; children?: React.ReactNode;
        onClick?: (e: unknown) => void; onDragStart?: () => void; onDragEnd?: (e: unknown) => void;
    }) => (
        <div data-konva-group="" data-testid={id} data-x={x} data-y={y} data-draggable={draggable ? '' : undefined}>
            <button type="button" data-testid={`${id}-select`} onClick={() => onClick?.({ cancelBubble: false, evt: { shiftKey: false } })}>Select</button>
            {draggable && (
                <button type="button" data-testid={`${id}-drop`} onClick={() => { onDragStart?.(); onDragEnd?.({ target: { x: () => x + 40, y: () => y + 25, position: () => undefined } }); }}>Drop</button>
            )}
            {children}
        </div>
    );
    return { Stage, Layer: Pass, Group, Rect: Nothing, Circle: Nothing, Line: Nothing, Text: Nothing, Transformer: Nothing };
});
vi.mock('konva', () => ({ default: {} }));

// The board's stream: the live client's seam (tests/helpers/fakeLiveClient.ts), so a test can be "another viewer".
const rt = vi.hoisted(() => ({ channels: [] as unknown[] }));
vi.mock('../lib/liveClient', async (orig) => (await import('./helpers/fakeLiveClient')).fakeLiveModule(await orig(), rt));

const rpcAction = vi.fn();
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction }) }));

const { default: TacticalBoard } = await import('../components/views/operations/board/TacticalBoard');

beforeAll(() => {
    if (!('ResizeObserver' in globalThis)) {
        (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
    }
});

const OP_ID = '4b71c9e2-5a3d-4c11-9b7e-0f3a2d1c5e88';
const mark = (id: number, extra: Partial<OperationBoardElement> = {}) => ({
    id, operationId: OP_ID, elementType: 'waypoint', label: 'Rally', posX: 100, posY: 100, rotation: 0, color: '#f59e0b', data: {}, layer: 0, sortOrder: 0, ...extra,
}) as unknown as OperationBoardElement;
const opWith = (els: OperationBoardElement[]) => ({ id: OP_ID, name: 'Lantern', boardElements: els }) as unknown as HydratedOperation;
const writes = () => rpcAction.mock.calls;

beforeEach(() => {
    rt.channels = [];
    let next = 50;
    rpcAction.mockImplementation(async (action: string, p: { data?: Record<string, unknown> }) => {
        if (action === 'operation:add_board_element') return { id: next++, operationId: OP_ID, ...(p.data ?? {}) };
        return undefined;
    });
});
afterEach(() => { cleanup(); rpcAction.mockReset(); });

/** Press at (x1, y1), move to (x2, y2), let go: pointer events only, as a finger sends them. */
function touchDrag(x1: number, y1: number, x2: number, y2: number) {
    const s = screen.getByTestId('stage');
    fireEvent.pointerDown(s, { clientX: x1, clientY: y1, pointerType: 'touch' });
    fireEvent.pointerMove(s, { clientX: (x1 + x2) / 2, clientY: (y1 + y2) / 2, pointerType: 'touch' });
    fireEvent.pointerMove(s, { clientX: x2, clientY: y2, pointerType: 'touch' });
    fireEvent.pointerUp(s, { clientX: x2, clientY: y2, pointerType: 'touch' });
}

/** The same with a mouse, as a browser sends it: a pointer event and its mouse event for each step, then the click. */
function mouseDrag(x1: number, y1: number, x2: number, y2: number) {
    const s = screen.getByTestId('stage');
    fireEvent.pointerDown(s, { clientX: x1, clientY: y1, pointerType: 'mouse' });
    fireEvent.mouseDown(s, { clientX: x1, clientY: y1 });
    fireEvent.pointerMove(s, { clientX: x2, clientY: y2, pointerType: 'mouse' });
    fireEvent.mouseMove(s, { clientX: x2, clientY: y2 });
    fireEvent.pointerUp(s, { clientX: x2, clientY: y2, pointerType: 'mouse' });
    fireEvent.mouseUp(s, { clientX: x2, clientY: y2 });
    fireEvent.click(s, { clientX: x2, clientY: y2 });
}

describe('an editor places, moves, edits and deletes through the RPCs', () => {
    it('a zone dragged out with a finger is placed (red before: the stage heard mouse events only)', async () => {
        render(<TacticalBoard operation={opWith([])} canManage onRefresh={() => undefined} />);
        fireEvent.click(screen.getByRole('button', { name: 'Place a zone' }));
        await act(async () => { touchDrag(100, 100, 300, 250); });
        const adds = writes().filter(([a]) => a === 'operation:add_board_element');
        expect(adds).toHaveLength(1);
        expect(adds[0][1]).toMatchObject({ operationId: OP_ID, data: { elementType: 'zone', posX: 100, posY: 100, width: 200, height: 150 } });
    });

    it('a freehand stroke with a pen or a finger is placed as a line', async () => {
        render(<TacticalBoard operation={opWith([])} canManage onRefresh={() => undefined} />);
        fireEvent.click(screen.getByRole('button', { name: 'Draw freehand' }));
        await act(async () => { touchDrag(10, 10, 90, 60); });
        const adds = writes().filter(([a]) => a === 'operation:add_board_element');
        expect(adds).toHaveLength(1);
        expect(adds[0][1]).toMatchObject({ data: { elementType: 'line', data: { freehand: true } } });
    });

    it('with a mouse a zone is placed once (its pointer and mouse events are one press), and a click places a unit', async () => {
        render(<TacticalBoard operation={opWith([])} canManage onRefresh={() => undefined} />);
        fireEvent.click(screen.getByRole('button', { name: 'Place a zone' }));
        await act(async () => { mouseDrag(100, 100, 300, 250); });
        expect(writes().filter(([a]) => a === 'operation:add_board_element')).toHaveLength(1);
        fireEvent.click(screen.getByRole('button', { name: 'Place a unit' }));
        await act(async () => { fireEvent.click(screen.getByTestId('stage'), { clientX: 400, clientY: 300 }); });
        const adds = writes().filter(([a]) => a === 'operation:add_board_element');
        expect(adds).toHaveLength(2);
        expect(adds[1][1]).toMatchObject({ data: { elementType: 'unit', posX: 400, posY: 300 } });
    });

    it('a mark is moved, relabelled and deleted, each through its RPC, and the board asks for a fresh read after each', async () => {
        const onRefresh = vi.fn();
        render(<TacticalBoard operation={opWith([mark(7)])} canManage onRefresh={onRefresh} />);
        await act(async () => { fireEvent.click(screen.getByTestId('el-7-drop')); });
        expect(rpcAction).toHaveBeenCalledWith('operation:update_board_element', { elementId: 7, data: { posX: 140, posY: 125 }, operationId: OP_ID });
        fireEvent.click(screen.getByTestId('el-7-select'));
        fireEvent.change(screen.getByLabelText('Label'), { target: { value: 'Rally 2' } });
        await act(async () => { fireEvent.keyDown(screen.getByLabelText('Label'), { key: 'Enter' }); });
        expect(rpcAction).toHaveBeenCalledWith('operation:update_board_element', { elementId: 7, data: { label: 'Rally 2' }, operationId: OP_ID });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Delete the mark/ })); });
        expect(rpcAction).toHaveBeenCalledWith('operation:delete_board_element', { elementId: 7, operationId: OP_ID });
        expect(onRefresh).toHaveBeenCalledTimes(3);
    });

    it('An Icon or an unknown kind saved with no colour is drawn in the neutral grey, never the alert hue', () => {
        const grey = 'rgb(148, 163, 184)';
        render(<TacticalBoard operation={opWith([mark(8, { elementType: 'icon', color: null } as never), mark(9, { elementType: 'beacon', color: '' } as never), mark(10, { elementType: 'unit', color: null } as never)])} canManage onRefresh={vi.fn()} />);
        fireEvent.click(screen.getByTestId('el-8-select'));
        expect(screen.getByTestId('board-card-kind-icon').style.color).toBe(grey);
        fireEvent.click(screen.getByTestId('el-9-select'));
        expect(screen.getByTestId('board-card-kind-icon').style.color).toBe(grey);
        // A kind with a tool keeps its tool's hue (the Unit's blue).
        fireEvent.click(screen.getByTestId('el-10-select'));
        expect(screen.getByTestId('board-card-kind-icon').style.color).toBe('rgb(59, 130, 246)');
    });

    it('a mark the server has not confirmed yet cannot be moved, opened or deleted: its id is not a row anyone can write', async () => {
        let land: (v: unknown) => void = () => undefined;
        rpcAction.mockImplementation(async (action: string) => {
            if (action === 'operation:add_board_element') return new Promise((r) => { land = r; });
            return undefined;
        });
        render(<TacticalBoard operation={opWith([])} canManage onRefresh={() => undefined} />);
        fireEvent.click(screen.getByRole('button', { name: 'Place a unit' }));
        await act(async () => { fireEvent.click(screen.getByTestId('stage'), { clientX: 50, clientY: 50 }); });
        // The placeholder is drawn at once, but holds still until the server answers.
        expect(screen.getByTestId('el--1')).not.toHaveAttribute('data-draggable');
        fireEvent.click(screen.getByTestId('el--1-select'));
        expect(screen.queryByTestId('board-card')).toBeNull();
        // Nor is it selected: with the hand free, a click on it and then Delete send no delete for an id below zero.
        fireEvent.click(screen.getByRole('button', { name: 'Pan and select' }));
        fireEvent.click(screen.getByTestId('el--1-select'));
        await act(async () => { fireEvent.keyDown(screen.getByLabelText('Tactical board. Pick a tool, then click to place.'), { key: 'Delete' }); });
        expect(writes().filter(([a]) => a === 'operation:delete_board_element')).toEqual([]);
        await act(async () => { land({ id: 60, operationId: OP_ID, elementType: 'unit', posX: 50, posY: 50 }); });
        expect(writes().filter(([a]) => a === 'operation:update_board_element')).toHaveLength(0);
    });

    it('while a tool is in hand the board takes the finger (touch-action none, or a tablet pans the page and cancels the stroke); with none it does not', () => {
        render(<TacticalBoard operation={opWith([])} canManage onRefresh={() => undefined} />);
        const board = screen.getByLabelText('Tactical board. Pick a tool, then click to place.');
        expect(board.style.touchAction).toBe('');
        fireEvent.click(screen.getByRole('button', { name: 'Place a zone' }));
        expect(board.style.touchAction).toBe('none');
        fireEvent.keyDown(board, { key: 'Escape' });
        expect(board.style.touchAction).toBe('');
    });
});

describe('the change reaches other viewers on the board\'s stream', () => {
    it('another viewer\'s add, move and delete land on this board without a read', async () => {
        render(<TacticalBoard operation={opWith([mark(7)])} canManage={false} onRefresh={() => undefined} />);
        const live = lastLive(rt);
        expect(live.opts.path).toBe(`/api/live/board/${OP_ID}`);
        expect(live.starts).toBe(1);
        const say = (payload: unknown) => act(async () => { await live.handlers.get('board_element_update')?.({ payload }); });
        await say({ op: 'add', element: mark(8, { label: 'Alpha', posX: 300, posY: 40 }) });
        expect(screen.getByTestId('el-8')).toBeInTheDocument();
        await say({ op: 'update', elementId: 7, changes: { posX: 260, posY: 180 } });
        expect(screen.getByTestId('el-7')).toHaveAttribute('data-x', '260');
        await say({ op: 'delete', elementId: 8 });
        expect(screen.queryByTestId('el-8')).toBeNull();
        expect(writes()).toHaveLength(0);
    });

    it("this tab's own add comes back on the stream with its nonce: the placeholder gives way to the row, drawn once", async () => {
        let land: (v: unknown) => void = () => undefined;
        rpcAction.mockImplementation(async (action: string) => (action === 'operation:add_board_element' ? new Promise((r) => { land = r; }) : undefined));
        render(<TacticalBoard operation={opWith([])} canManage onRefresh={() => undefined} />);
        fireEvent.click(screen.getByRole('button', { name: 'Place a unit' }));
        await act(async () => { fireEvent.click(screen.getByTestId('stage'), { clientX: 50, clientY: 50 }); });
        expect(screen.getByTestId('el--1')).toBeInTheDocument();
        const sent = rpcAction.mock.calls.find(([a]) => a === 'operation:add_board_element')![1] as { clientNonce: string };
        const live = lastLive(rt);
        await act(async () => {
            await live.handlers.get('board_element_update')?.({ payload: { op: 'add', element: mark(61, { elementType: 'unit', posX: 50, posY: 50 }), clientNonce: sent.clientNonce } });
        });
        expect(screen.queryByTestId('el--1')).toBeNull();
        expect(screen.getAllByTestId('el-61')).toHaveLength(1);
        await act(async () => { land({ id: 61, operationId: OP_ID, elementType: 'unit', posX: 50, posY: 50 }); });
    });
});

describe('a viewer who may not edit is shown no editing control', () => {
    it('no tools, no drag, no label field and no delete: the mark\'s card reads back only', () => {
        render(<TacticalBoard operation={opWith([mark(7)])} canManage={false} onRefresh={() => undefined} />);
        expect(screen.queryByRole('toolbar', { name: 'Board tools' })).toBeNull();
        expect(screen.getByTestId('el-7')).not.toHaveAttribute('data-draggable');
        fireEvent.click(screen.getByTestId('el-7-select'));
        expect(screen.getByTestId('board-card-label')).toHaveTextContent('Rally');
        expect(screen.queryByLabelText('Label')).toBeNull();
        expect(screen.queryByRole('button', { name: /Delete the mark/ })).toBeNull();
        touchDrag(10, 10, 200, 200);
        fireEvent.click(screen.getByTestId('stage'), { clientX: 20, clientY: 20 });
        expect(writes()).toHaveLength(0);
    });
});

// Every card's header is the org's accent.
describe('the mark\'s card heads in the accent', () => {
    it('"The mark" is the accent for an editor and a reader alike', () => {
        render(<TacticalBoard operation={opWith([mark(7)])} canManage={false} onRefresh={() => undefined} />);
        fireEvent.click(screen.getByTestId('el-7-select'));
        expect(screen.getByTestId('board-card-title').className).toMatch(/\btext-accent\b/);
    });
});
