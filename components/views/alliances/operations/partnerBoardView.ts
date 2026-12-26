import type { LinkBoardMark } from '../../../../lib/link/types';

/** Where the board stands in its frame, and how big. */
export interface BoardView { x: number; y: number; scale: number }

export const ZOOM_MIN = 0.02;
export const ZOOM_MAX = 4;
/** Room round a mark for its ring and its label. */
const ROUND = 48;

const held = (scale: number): number => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, scale));

/** Every mark in the frame, no bigger than they were drawn. */
export function fitted(marks: readonly LinkBoardMark[], frame: { width: number; height: number }): BoardView {
    if (marks.length === 0 || frame.width <= 0 || frame.height <= 0) return { x: 0, y: 0, scale: 1 };
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const m of marks) {
        const xs = [m.x], ys = [m.y];
        if (m.points) m.points.forEach((p, i) => (i % 2 === 0 ? xs.push(m.x + p) : ys.push(m.y + p)));
        else { xs.push(m.x + (m.width ?? 0)); ys.push(m.y + (m.height ?? 0)); }
        for (const x of xs) { left = Math.min(left, x); right = Math.max(right, x); }
        for (const y of ys) { top = Math.min(top, y); bottom = Math.max(bottom, y); }
    }
    left -= ROUND; top -= ROUND; right += ROUND; bottom += ROUND;
    const scale = held(Math.min(1, frame.width / (right - left), frame.height / (bottom - top)));
    return { scale, x: (frame.width - (left + right) * scale) / 2, y: (frame.height - (top + bottom) * scale) / 2 };
}

/** Another size, with what is under `at` staying where it is. */
export function zoomedAt(view: BoardView, scale: number, at: { x: number; y: number }): BoardView {
    const to = held(scale);
    return { scale: to, x: at.x - ((at.x - view.x) / view.scale) * to, y: at.y - ((at.y - view.y) / view.scale) * to };
}
