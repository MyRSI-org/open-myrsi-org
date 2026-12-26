// A partner's operation on our screen: its command structure and its tactical board, on both grounds, drawn and never drawn on.
import React from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { contrastRatio } from '../lib/a11y';
import { planOf } from '../lib/link/projection';
import { fitted, zoomedAt } from '../components/views/alliances/operations/partnerBoardView';
import type { LinkOperation } from '../lib/link/types';

const h = vi.hoisted(() => ({ op: null as unknown }));
// A canvas draws nothing here: each shape says what it was handed
vi.mock('react-konva', () => {
    type P = { children?: React.ReactNode; fill?: string; stroke?: string; text?: string; points?: number[]; draggable?: boolean; scaleX?: number };
    const shape = (kind: string) => ({ fill, stroke, text, points }: P) => <i data-k={kind} data-fill={fill} data-stroke={stroke} data-points={points?.join()}>{text}</i>;
    const Pass = ({ children, draggable }: P) => <div data-drag={draggable === undefined ? undefined : String(draggable)}>{children}</div>;
    return { Stage: ({ children, scaleX }: P) => <div data-testid="stage" data-scale={scaleX}>{children}</div>, Layer: Pass, Group: Pass, Rect: shape('rect'), Circle: shape('circle'), Line: shape('line'), Text: shape('text') };
});
vi.mock('konva', () => ({ default: {} }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: (p: string) => p === 'operations:view', currentUser: { id: 1 } }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../components/views/alliances/shared/useLinkRead', () => ({ useLinkRead: () => ({ status: 'ready', data: h.op, reload: () => undefined }) }));

const PartnerOperationView = (await import('../components/views/alliances/operations/PartnerOperationView')).default;
const withPlan = (more: Record<string, unknown>): LinkOperation => ({ id: 'o', partnerId: 'p', partnerName: 'Atlas', partnerTheirName: null, accepted: false, invitedAt: '2949-01-01T00:00:00.000Z', updatedAt: null, plan: planOf({ name: 'Long Haul', status: 'Scheduled', ...more }) });

beforeAll(() => {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
        constructor(private readonly tell: (e: unknown[]) => void) {}
        observe() { queueMicrotask(() => act(() => this.tell([{ contentRect: { width: 400, height: 400 } }]))); }
        disconnect() {}
    };
});
beforeEach(() => {
    h.op = withPlan({
        commandNodes: [{ id: 1, label: 'Command' }, { id: 2, parentId: 1, label: 'Wing one' }],
        boardElements: [{ elementType: 'text', label: 'Rally here', posX: 0, posY: 0, color: '#ffffff' }, { elementType: 'unit', label: 'Lancers', posX: 900, posY: 900 }, { elementType: 'line', posX: 0, posY: 0, data: { points: [0, 0, 50, 50] } }],
    });
});
afterEach(() => { cleanup(); document.body.removeAttribute('data-ground'); });

describe('a partner\'s operation', () => {
    it('shows who answers to whom', () => {
        render(<PartnerOperationView id="o" onGone={() => undefined} />);
        expect(Array.from(screen.getByTestId('partner-command').querySelectorAll('li')).map((l) => [l.textContent, l.getAttribute('data-depth')])).toEqual([['Command', '0'], ['Wing one', '1']]);
    });
    it('and its board, whole, with nothing on it to move', async () => {
        render(<PartnerOperationView id="o" onGone={() => undefined} />);
        const stage = await screen.findByTestId('stage');
        expect(stage).toHaveTextContent('Rally here');
        expect(stage).toHaveTextContent('Lancers');
        expect(stage.querySelector('[data-k="line"]')).toHaveAttribute('data-points', '0,0,50,50');
        expect(stage.querySelector('[data-drag="true"]')).toBeNull();
        const whole = Number(stage.getAttribute('data-scale'));
        expect(whole).toBeLessThan(0.5);
        fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
        await waitFor(() => expect(Number(screen.getByTestId('stage').getAttribute('data-scale'))).toBeGreaterThan(whole));
        fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
        expect(Number(screen.getByTestId('stage').getAttribute('data-scale'))).toBe(whole);
    });
    it('white words are read on the light ground', async () => {
        document.body.setAttribute('data-ground', 'light');
        render(<PartnerOperationView id="o" onGone={() => undefined} />);
        const words = (await screen.findByText('Rally here')).getAttribute('data-fill')!;
        expect(contrastRatio(words, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    });
    it('neither is drawn when there is none', () => {
        h.op = withPlan({});
        render(<PartnerOperationView id="o" onGone={() => undefined} />);
        expect(screen.queryByTestId('partner-command')).toBeNull();
        expect(screen.queryByTestId('partner-board')).toBeNull();
    });
});

describe('the frame', () => {
    const marks = planOf({ boardElements: [{ elementType: 'zone', posX: -500, posY: 0, width: 300, height: 200 }, { elementType: 'line', posX: 900, posY: 900, data: { points: [0, 0, 400, -50] } }] })!.board;
    it('holds every mark', () => {
        const v = fitted(marks, { width: 320, height: 420 });
        for (const [x, y] of [[-500, 0], [-200, 200], [1300, 850], [900, 900]]) {
            expect(x * v.scale + v.x).toBeGreaterThanOrEqual(0); expect(x * v.scale + v.x).toBeLessThanOrEqual(320);
            expect(y * v.scale + v.y).toBeGreaterThanOrEqual(0); expect(y * v.scale + v.y).toBeLessThanOrEqual(420);
        }
    });
    it('zooms about the point it is asked to', () => {
        const from = { x: 10, y: 20, scale: 1 }, at = { x: 110, y: 220 };
        expect(zoomedAt(from, 2, at)).toEqual({ scale: 2, x: -90, y: -180 });
    });
});
