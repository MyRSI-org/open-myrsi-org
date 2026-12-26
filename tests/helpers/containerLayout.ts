/**
 * Which utilities hold at a page width. jsdom runs no CSS, so a page laid out by container queries is read from its own
 * classes the way the browser's cascade applies them; a plain utility always, one behind a named Tailwind container
 * variant (`@5xl/fin:`, `@min-[92.5rem]/fin:`) once that container is that wide, and one behind
 * `[@media(min-height:Nrem)]:` once the viewport is that tall. A wider container rule is emitted later and wins. Any other
 * variant (`md:`, `hover:`, `max-md:`) is outside what this reads and is skipped.
 */
const REM = 16;
/** Tailwind's container sizes, in rem. */
const SIZES: Readonly<Record<string, number>> = {
    '3xs': 16, '2xs': 18, xs: 20, sm: 24, md: 28, lg: 32, xl: 36, '2xl': 42, '3xl': 48, '4xl': 56, '5xl': 64, '6xl': 72, '7xl': 80,
};

interface Token { util: string; container: string | null; minPx: number; minHeightPx: number }

function parse(token: string): Token | null {
    let rest = token;
    let container: string | null = null;
    let minPx = 0;
    let minHeightPx = 0;
    const c = /^@(?:min-\[(\d+(?:\.\d+)?)rem\]|([0-9]?x?[a-z]+))\/([a-z]+):(.+)$/.exec(rest);
    if (c) {
        const rem = c[1] !== undefined ? Number(c[1]) : SIZES[c[2]];
        if (rem === undefined) return null;
        container = c[3];
        minPx = rem * REM;
        rest = c[4];
    }
    const m = /^\[@media\(min-height:(\d+(?:\.\d+)?)rem\)\]:(.+)$/.exec(rest);
    if (m) {
        minHeightPx = Number(m[1]) * REM;
        rest = m[2];
    }
    // Another variant in front (md:, hover:, an unnamed container): not read here.
    if (!rest.startsWith('[') && rest.includes(':')) return null;
    if (rest.startsWith('@')) return null;
    return { util: rest, container, minPx, minHeightPx };
}

export interface At {
    /** Each named container's width in px (a container not named is taken as 0 wide). */
    widths: Readonly<Record<string, number>>;
    /** The viewport's height in px (default 1000). */
    viewportHeight?: number;
}

/** The utilities in effect on `el`, in cascade order (a later one overrides an earlier one of the same property). */
export function utilitiesAt(el: Element, at: At): string[] {
    const vh = at.viewportHeight ?? 1000;
    return [...el.classList]
        .map(parse)
        .filter((t): t is Token => t !== null)
        .filter((t) => (t.container === null || (at.widths[t.container] ?? 0) >= t.minPx) && vh >= t.minHeightPx)
        .map((t, i) => ({ t, i }))
        .sort((a, b) => a.t.minPx - b.t.minPx || a.t.minHeightPx - b.t.minHeightPx || a.i - b.i)
        .map(({ t }) => t.util);
}

/** The one utility of a property group that wins at that width (e.g. /^grid-cols-/), or undefined. */
export function winning(el: Element, at: At, group: RegExp): string | undefined {
    return utilitiesAt(el, at).filter((u) => group.test(u)).at(-1);
}

export const DISPLAY = /^(hidden|block|inline|inline-block|inline-flex|flex|grid|contents)$/;

/** Whether `el` is drawn at that width (its own display; its ancestors are the caller's to check). */
export function shownAt(el: Element, at: At): boolean {
    return winning(el, at, DISPLAY) !== 'hidden';
}
