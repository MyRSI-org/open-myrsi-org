/**
 * The brush. It only adds: a stroke is a bar over the picture, baked in when the picture is drawn again for sending, and
 * nothing here takes one away (there is no unblur brush). Strokes are in the page's own pixels, so a stroke means the same
 * thing whatever size the preview is drawn at.
 */
export interface BrushRect { x: number; y: number; w: number; h: number }

export interface FrameSize { width: number; height: number }

/** Smaller than this is a click, not a stroke. */
export const MIN_STROKE = 6;

const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi);

/** The rectangle a drag from `a` to `b` covers, inside the picture. */
export function dragRect(a: { x: number; y: number }, b: { x: number; y: number }, size: FrameSize): BrushRect {
    const x1 = clamp(Math.min(a.x, b.x), 0, size.width);
    const y1 = clamp(Math.min(a.y, b.y), 0, size.height);
    const x2 = clamp(Math.max(a.x, b.x), 0, size.width);
    const y2 = clamp(Math.max(a.y, b.y), 0, size.height);
    return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

/** The brush with one more stroke; a stroke too small to see adds nothing. Never shorter than it was. */
export function addStroke(brush: readonly BrushRect[], r: BrushRect): readonly BrushRect[] {
    if (!(r.w >= MIN_STROKE && r.h >= MIN_STROKE)) return brush;
    return [...brush, { x: r.x, y: r.y, w: r.w, h: r.h }];
}

/** A keyboard stroke: the area with a little room round it, so the bar covers the text's edges. */
export function regionStroke(r: BrushRect, size: FrameSize, pad = 3): BrushRect {
    return dragRect({ x: r.x - pad, y: r.y - pad }, { x: r.x + r.w + pad, y: r.y + r.h + pad }, size);
}

/** Is this area already under the brush? */
export function covered(brush: readonly BrushRect[], r: BrushRect): boolean {
    return brush.some((b) => b.x <= r.x && b.y <= r.y && b.x + b.w >= r.x + r.w && b.y + b.h >= r.y + r.h);
}
