import React from 'react';
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import type { HydratedOperation, OperationBoardElement } from '../types';

// =============================================================================
// ui-lows (honest-q17 verify LOW 2): deleting several marks one at a time, where the last was already gone, used to end on
// "That mark is no longer on the board. Nothing was changed." over marks that WERE deleted. A run that removed marks says the
// last real refusal or nothing; a run that removed none keeps the gone mark's words (opBoardRefusal pins that).
// =============================================================================

// Konva cannot draw in jsdom: a mark stands in as a button whose click (shift held or not) selects it.
vi.mock('react-konva', () => {
    const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
    const Nothing = () => null;
    const Group = ({ id, onClick, children }: { id?: string; onClick?: (e: unknown) => void; children?: React.ReactNode }) => (
        <button type="button" data-testid={id} onClick={(e) => onClick?.({ cancelBubble: false, evt: { shiftKey: e.shiftKey } })}>{children}</button>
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

const mark = (id: number) => ({ id, operationId: 'op-1', elementType: 'waypoint', label: `Mark ${id}`, posX: 100 * id, posY: 100, width: null, height: null, rotation: 0, color: '#f59e0b', data: {}, layer: 0, sortOrder: id }) as unknown as OperationBoardElement;
const op = { id: 'op-1', name: 'Lantern', boardElements: [mark(7), mark(8)] } as unknown as HydratedOperation;
const GONE = 'That mark is no longer on the board. Nothing was changed.';

describe('deleting several marks', () => {
    it('one deleted, the last already gone: no "no longer on the board" over the run', async () => {
        const deletes: unknown[] = [];
        rpcAction.mockImplementation(async (action: string, payload: { elementId: number }) => {
            if (action !== 'operation:delete_board_element') return {};
            deletes.push(payload.elementId);
            if (payload.elementId === 8) throw Object.assign(new Error('x'), { code: 'OP_MARK_GONE', body: { message: GONE } });
            return {};
        });
        render(<TacticalBoard operation={op} canManage onRefresh={() => undefined} />);
        fireEvent.click(screen.getByTestId('el-7'));
        fireEvent.click(screen.getByTestId('el-8'), { shiftKey: true });
        fireEvent.keyDown(screen.getByLabelText(/Tactical board\. Select a tool/), { key: 'Delete' });
        await waitFor(() => expect(deletes).toEqual([7, 8]));
        await waitFor(() => expect(screen.queryByText(GONE)).toBeNull());
        expect(screen.queryByRole('alert')).toBeNull();
    });
});
