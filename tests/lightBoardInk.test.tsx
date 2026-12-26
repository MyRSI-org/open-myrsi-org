import React from 'react';
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react';
import type { HydratedOperation, OperationBoardElement } from '../types';
import { contrastRatio } from '../lib/a11y';
import { drawnColour, MARK_FLOOR, pickedColour, TEXT_FLOOR, washOver } from '../lib/orgTheme';

// =============================================================================
// The tactical board draws each saved mark colour fitted to the ground at draw time. The saved value never changes (the side
// card's picker shows it as saved); a word on the board (a Text mark, a zone's or a line's label) clears 4.5:1 on every
// light surface and a stroke, a fill or a symbol 3:1, so a white Text mark reads on light; the board's own ink (the grid,
// the selection, the label plates) follows the ground. Dark draws as it always did, value for value, save a saved colour
// that cannot be read there (a navy Text mark picked on light), which is lifted. A marker's symbol sits on its own glow, and
// on light it clears 3:1 there, not only on the bare ground.
// =============================================================================

// Konva cannot draw in jsdom: each shape is an element carrying the colours it was handed.
vi.mock('react-konva', async () => {
    const R = await import('react');
    type P = { children?: React.ReactNode; fill?: string; stroke?: string; text?: string; opacity?: number; ref?: React.Ref<unknown> };
    const shape = (kind: string) => ({ fill, stroke, text, opacity }: P) => (
        <i data-k={kind} data-fill={fill} data-stroke={stroke} data-text={text} data-opacity={opacity} />
    );
    const api = { getPointerPosition: () => ({ x: 0, y: 0 }), getStage: () => api, findOne: () => null };
    const Stage = ({ ref, children }: P) => { R.useImperativeHandle(ref, () => api); return <div data-testid="stage">{children}</div>; };
    const Pass = ({ children }: P) => <div>{children}</div>;
    const Group = ({ id, onClick, children }: { id?: string; onClick?: (e: unknown) => void; children?: React.ReactNode }) => (
        <div data-testid={id}>
            <button type="button" data-testid={`${id}-select`} onClick={() => onClick?.({ cancelBubble: false, evt: { shiftKey: false } })}>Select</button>
            {children}
        </div>
    );
    return { Stage, Layer: Pass, Group, Rect: shape('rect'), Circle: shape('circle'), Line: shape('line'), Text: shape('text'), Transformer: () => null };
});
vi.mock('konva', () => ({ default: {} }));
const rt = vi.hoisted(() => ({ channels: [] as unknown[] }));
vi.mock('../lib/liveClient', async (orig) => (await import('./helpers/fakeLiveClient')).fakeLiveModule(await orig(), rt));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: vi.fn(async () => undefined) }) }));

const { default: TacticalBoard } = await import('../components/views/operations/board/TacticalBoard');
const { BOARD_INK } = await import('../components/views/operations/board/boardInk');

beforeAll(() => {
    if (!('ResizeObserver' in globalThis)) {
        (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
    }
});
afterEach(() => { cleanup(); document.body.removeAttribute('data-ground'); });

/** Every surface a light board mark is drawn over (styles/surfaces.css, the light block): page, panel, panel-2, band, well. */
const LIGHT_SURFACES = ['#eef1f6', '#ffffff', '#f6f8fb', '#e4e9f0', '#e8ecf2'];
const worstOnLight = (hex: string) => Math.min(...LIGHT_SURFACES.map((s) => contrastRatio(hex, s)));
/** An rgba() plate over an opaque surface, as the canvas paints it. */
const plateOver = (rgba: string, under: string): string => {
    const [r, g, b, a] = rgba.replace(/[^\d.,]/g, '').split(',').map(Number);
    const u = [1, 3, 5].map((i) => parseInt(under.slice(i, i + 2), 16));
    return '#' + [r, g, b].map((v, i) => Math.round(v * a + u[i] * (1 - a)).toString(16).padStart(2, '0')).join('');
};

const OP_ID = '4b71c9e2-5a3d-4c11-9b7e-0f3a2d1c5e88';
const mark = (id: number, extra: Partial<OperationBoardElement>) => ({
    id, operationId: OP_ID, elementType: 'waypoint', label: '', posX: 100, posY: 100, rotation: 0, color: '#f59e0b', data: {}, layer: 0, sortOrder: id, ...extra,
}) as unknown as OperationBoardElement;
const BOARD = [
    mark(1, { elementType: 'text', label: 'Hold here', color: '#e2e8f0' }),
    mark(2, { elementType: 'waypoint', label: 'Rally', color: '#f59e0b' }),
    mark(3, { elementType: 'line', label: 'Approach', color: '#ffffff', width: 200 }),
    mark(4, { elementType: 'unit', label: 'Odd', color: 'red' }),
    mark(5, { elementType: 'text', label: 'Navy note', color: '#0f172a' }),
];
const mountWith = (elements: OperationBoardElement[]) =>
    render(<TacticalBoard operation={{ id: OP_ID, name: 'Lantern', boardElements: elements } as unknown as HydratedOperation} canManage onRefresh={() => undefined} />);
const mount = () => mountWith(BOARD);
/** The board's palette (TacticalBoard.tsx ELEMENT_TOOLS) and the seeded service types' colours, as saved. */
const PALETTE = ['#3b82f6', '#f59e0b', '#60a5fa', '#22c55e', '#94a3b8', '#e2e8f0', '#fb7185', '#38bdf8', '#f87171', '#fb923c'];
const DARK_SURFACES = ['#060a12', '#0a1120', '#0d1424'];
const textFill = (words: string) => document.querySelector(`[data-k="text"][data-text="${words}"]`)!.getAttribute('data-fill')!;
const inMark = (id: number, sel: string) => screen.getByTestId(`el-${id}`).querySelector(sel)!;
const gridStroke = () => document.querySelector('[data-k="line"][data-opacity="0.05"]')!.getAttribute('data-stroke');

describe('the board on dark: as it always drew, value for value', () => {
    it('the board ink table is the dark board\'s literals', () => {
        expect(BOARD_INK.dark).toEqual({ mark: '#38bdf8', markWash: '#38bdf820', plate: 'rgba(0,0,0,0.6)', platePicked: '#0c4a6e', labelInk: '#ffffff' });
    });
    it('every saved colour is drawn as saved, the grid is the sky, the plate black', () => {
        mount();
        expect(textFill('Hold here')).toBe('#e2e8f0');
        expect(textFill('Approach')).toBe('#ffffff');
        expect(inMark(2, '[data-k="text"][data-text="◉"]').getAttribute('data-fill')).toBe('#f59e0b');
        expect(inMark(4, '[data-k="text"][data-text="⚔"]').getAttribute('data-fill')).toBe('red');
        expect(inMark(2, '[data-k="rect"]').getAttribute('data-fill')).toBe('rgba(0,0,0,0.6)');
        expect(textFill('Rally')).toBe('#ffffff');
        expect(gridStroke()).toBe('#38bdf8');
    });
    it('every palette colour draws as saved on dark: the mark, its glow and its symbol', () => {
        mountWith(PALETTE.map((color, i) => mark(10 + i, { elementType: 'unit', color })));
        PALETTE.forEach((color, i) => {
            expect(inMark(10 + i, '[data-k="circle"]').getAttribute('data-fill'), color).toBe(`${color}20`);
            expect(inMark(10 + i, '[data-k="text"]').getAttribute('data-fill'), color).toBe(color);
        });
    });
    // Verify 2: a Text mark a member on Dark picked and read there is drawn as saved, though it stands under 4.5:1 on panel-2.
    it('a blue-600 Text mark and an indigo line are drawn as saved on dark: words and strokes alike', () => {
        mountWith([
            mark(20, { elementType: 'text', label: 'Blue note', color: '#2563eb' }),
            mark(21, { elementType: 'line', label: 'Indigo run', color: '#4f46e5', width: 200 }),
        ]);
        expect(textFill('Blue note')).toBe('#2563eb');
        expect(textFill('Indigo run')).toBe('#4f46e5');
        expect(inMark(21, '[data-k="line"]').getAttribute('data-stroke')).toBe('#4f46e5');
    });
    it('a navy Text mark picked on light is lifted on dark to read as a word (4.5:1 on every dark surface)', () => {
        mount();
        const fill = textFill('Navy note');
        expect(fill).toBe(pickedColour('#0f172a', 'dark', TEXT_FLOOR));
        expect(fill).not.toBe('#0f172a');
        expect(Math.min(...DARK_SURFACES.map((s) => contrastRatio(fill, s)))).toBeGreaterThanOrEqual(TEXT_FLOOR);
    });
});

describe('the board on light: saved colours fitted at draw time, the board ink follows the ground', () => {
    it('a white Text mark and a white line label read as words (4.5:1 on every light surface); a symbol clears 3:1', () => {
        document.body.setAttribute('data-ground', 'light');
        mount();
        for (const [words, saved] of [['Hold here', '#e2e8f0'], ['Approach', '#ffffff']] as const) {
            const fill = textFill(words);
            expect(fill, words).toBe(drawnColour(saved, 'light', TEXT_FLOOR));
            expect(worstOnLight(fill), words).toBeGreaterThanOrEqual(TEXT_FLOOR);
        }
        const symbol = inMark(2, '[data-k="text"][data-text="◉"]').getAttribute('data-fill')!;
        expect(symbol).toBe(drawnColour('#f59e0b', 'light', TEXT_FLOOR));
        expect(worstOnLight(symbol)).toBeGreaterThanOrEqual(MARK_FLOOR);
        // a saved colour light cannot read is drawn in the board's neutral, fitted
        expect(inMark(4, '[data-k="text"][data-text="⚔"]').getAttribute('data-fill')).toBe(drawnColour('#94a3b8', 'light', TEXT_FLOOR));
        // the navy picked on light reads there as saved
        expect(textFill('Navy note')).toBe('#0f172a');
    });
    it('a marker symbol clears 3:1 on its own glow over every light surface, for every palette colour', () => {
        document.body.setAttribute('data-ground', 'light');
        mountWith(PALETTE.map((color, i) => mark(10 + i, { elementType: 'unit', color })));
        PALETTE.forEach((color, i) => {
            const glow = inMark(10 + i, '[data-k="circle"]').getAttribute('data-fill')!;
            expect(glow, color).toMatch(/^#[0-9a-f]{6}20$/);
            const symbol = inMark(10 + i, '[data-k="text"]').getAttribute('data-fill')!;
            for (const under of LIGHT_SURFACES) {
                const lit = washOver(glow.slice(0, 7), under, 0x20 / 255);
                expect(contrastRatio(symbol, lit), `${color} over ${under}`).toBeGreaterThanOrEqual(MARK_FLOOR);
            }
        });
    });
    it('the grid is the fitted sky (3:1), and a label reads on its navy plate over the page and the band', () => {
        document.body.setAttribute('data-ground', 'light');
        mount();
        expect(gridStroke()).toBe(BOARD_INK.light.mark);
        expect(worstOnLight(BOARD_INK.light.mark)).toBeGreaterThanOrEqual(MARK_FLOOR);
        expect(BOARD_INK.light.markWash).toBe(`${BOARD_INK.light.mark}20`);
        const plate = inMark(2, '[data-k="rect"]').getAttribute('data-fill')!;
        expect(plate).toBe(BOARD_INK.light.plate);
        expect(textFill('Rally')).toBe(BOARD_INK.light.labelInk);
        for (const under of LIGHT_SURFACES) {
            expect(contrastRatio(BOARD_INK.light.labelInk, plateOver(plate, under)), under).toBeGreaterThanOrEqual(TEXT_FLOOR);
            expect(contrastRatio(BOARD_INK.light.labelInk, BOARD_INK.light.platePicked)).toBeGreaterThanOrEqual(TEXT_FLOOR);
        }
    });
    it('the saved value never changes: the side card\'s picker shows the Text mark as saved', () => {
        document.body.setAttribute('data-ground', 'light');
        mount();
        fireEvent.click(screen.getByTestId('el-1-select'));
        expect((document.getElementById('mark-colour-1') as HTMLInputElement).value).toBe('#e2e8f0');
        expect((screen.getByTestId('board-card-kind-icon') as HTMLElement).style.color).not.toBe('rgb(226, 232, 240)');
    });
    it('follows the body: a page that turns light redraws the marks fitted', async () => {
        mount();
        expect(textFill('Hold here')).toBe('#e2e8f0');
        await act(async () => { document.body.setAttribute('data-ground', 'light'); });
        await waitFor(() => expect(textFill('Hold here')).toBe(drawnColour('#e2e8f0', 'light', TEXT_FLOOR)));
    });
});
