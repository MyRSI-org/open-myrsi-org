import React from 'react';
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import type { HydratedOperation, OperationBoardElement } from '../types';

// =============================================================================
// The board says a refused write in words: a deputy whose grant ended, an operation closed in another tab, a
// fault. Before, every write's catch was empty and the mark simply snapped back or vanished.
// =============================================================================

// Konva cannot draw in jsdom: a mark stands in as a button that selects it, the way a click on its group does.
vi.mock('react-konva', () => {
    const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
    const Nothing = () => null;
    const Group = ({ id, onClick, children }: { id?: string; onClick?: (e: unknown) => void; children?: React.ReactNode }) => (
        <button type="button" data-testid={id} onClick={() => onClick?.({ cancelBubble: false, evt: { shiftKey: false } })}>{children}</button>
    );
    return { Stage: Pass, Layer: Pass, Group, Rect: Nothing, Circle: Nothing, Line: Nothing, Text: Nothing, Transformer: Nothing };
});
vi.mock('konva', () => ({ default: {} }));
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
afterEach(() => { cleanup(); rpcAction.mockReset(); });

const mark = { id: 7, operationId: 'op-1', elementType: 'waypoint', label: 'Rally', posX: 100, posY: 100, width: null, height: null, rotation: 0, color: '#f59e0b', data: {}, layer: 0, sortOrder: 0 } as unknown as OperationBoardElement;
const op = { id: 'op-1', name: 'Lantern', boardElements: [mark] } as unknown as HydratedOperation;

describe('a refused board write is said in words', () => {
    it('deleting a mark the server refuses shows its sentence, and a later write that lands clears it', async () => {
        rpcAction.mockImplementation(async (action: string) => {
            if (action === 'operation:delete_board_element') throw Object.assign(new Error('x'), { code: 'OP_CLOSED', body: { message: 'The operation has closed.' } });
            return {};
        });
        render(<TacticalBoard operation={op} canManage onRefresh={() => undefined} />);
        fireEvent.click(screen.getByTestId('el-7'));
        fireEvent.click(await screen.findByRole('button', { name: /Delete the mark/ }));
        expect(await screen.findByRole('alert')).toHaveTextContent('The operation has closed.');
        rpcAction.mockImplementation(async () => ({}));
        fireEvent.change(screen.getByLabelText('Label'), { target: { value: 'Rally 2' } });
        fireEvent.keyDown(screen.getByLabelText('Label'), { key: 'Enter' });
        await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    });

    it('a reader never sees an alert (they write nothing)', () => {
        render(<TacticalBoard operation={op} canManage={false} onRefresh={() => undefined} />);
        fireEvent.click(screen.getByTestId('el-7'));
        expect(screen.getByTestId('board-card-label')).toHaveTextContent('Rally');
        expect(screen.queryByRole('alert')).toBeNull();
        expect(screen.queryByRole('button', { name: /Delete the mark/ })).toBeNull();
    });
});

describe('A write that matched no mark says so and re-reads the board', () => {
    it('deleting a mark another planner already removed shows its words and asks the board to read itself again', async () => {
        rpcAction.mockImplementation(async (action: string) => {
            if (action === 'operation:delete_board_element') throw Object.assign(new Error('x'), { code: 'OP_MARK_GONE', body: { message: 'That mark is no longer on the board. Nothing was changed.' } });
            return {};
        });
        const onRefresh = vi.fn();
        render(<TacticalBoard operation={op} canManage onRefresh={onRefresh} />);
        fireEvent.click(screen.getByTestId('el-7'));
        fireEvent.click(await screen.findByRole('button', { name: /Delete the mark/ }));
        expect(await screen.findByRole('alert')).toHaveTextContent('That mark is no longer on the board. Nothing was changed.');
        expect(onRefresh).toHaveBeenCalled();
    });

    it('…while any other refusal does not re-read (the mark is still there to retry)', async () => {
        rpcAction.mockImplementation(async (action: string) => {
            if (action === 'operation:delete_board_element') throw Object.assign(new Error('x'), { code: 'OP_CLOSED', body: { message: 'The operation has closed.' } });
            return {};
        });
        const onRefresh = vi.fn();
        render(<TacticalBoard operation={op} canManage onRefresh={onRefresh} />);
        fireEvent.click(screen.getByTestId('el-7'));
        fireEvent.click(await screen.findByRole('button', { name: /Delete the mark/ }));
        expect(await screen.findByRole('alert')).toHaveTextContent('The operation has closed.');
        expect(onRefresh).not.toHaveBeenCalled();
    });
});
