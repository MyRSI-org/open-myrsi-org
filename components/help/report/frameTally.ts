import type { FrameCounts } from '../../../lib/capture/frameClone';
import type { BrushRect } from './frameBrush';

/** The picture's counts in words. "14 areas · 3 rules fired". */
export const areasWords = (n: number) => `${n} ${n === 1 ? 'area' : 'areas'}`;

/** Areas the three rules blurred, and how many of the three fired. A hatch is not a rule. */
export function frameTally(counts: FrameCounts): { areas: number; rules: number } {
    const fired = [counts.classified, counts.names, counts.secrets];
    return { areas: fired.reduce((a, b) => a + b, 0), rules: fired.filter((n) => n > 0).length };
}

/** A stable key per stroke: its place, and how many identical strokes came before it (the brush only grows). */
export function strokeKeys(brush: readonly BrushRect[]): string[] {
    const seen = new Map<string, number>();
    return brush.map((r) => {
        const at = `${Math.round(r.x)}:${Math.round(r.y)}:${Math.round(r.w)}:${Math.round(r.h)}`;
        const n = seen.get(at) ?? 0;
        seen.set(at, n + 1);
        return `${at}#${n}`;
    });
}

/** A region's key: regions are distinct by place (frameClone.ts reads them so). */
export const regionKey = (r: { x: number; y: number; w: number; h: number }) => `${Math.round(r.x)}:${Math.round(r.y)}:${Math.round(r.w)}:${Math.round(r.h)}`;
