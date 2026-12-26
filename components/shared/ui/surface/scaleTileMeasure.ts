/** ScaleTile's measure (pure, apart so the component file exports only the component). */
/** The tile's width and height at a step, in px: 14 × 8 at the bottom, 40 × 20 at the top of a six-step ladder. */
export function scaleTileBox(step: number | null, steps = 6): { w: number; h: number } {
    const n = Math.max(2, Math.floor(steps));
    const s = step === null || !Number.isFinite(step) ? (n - 1) / 2 : Math.min(n - 1, Math.max(0, Math.floor(step)));
    const t = s / (n - 1);
    return { w: Math.round(14 + t * 26), h: Math.round(8 + t * 12) };
}

