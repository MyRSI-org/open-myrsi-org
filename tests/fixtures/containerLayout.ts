// =============================================================================
// A class-driven layout model for jsdom (which has no layout engine and no container queries).
// =============================================================================
// It reads the Tailwind v4 classes a rendered element actually carries and resolves them the way
// the browser would at a given viewport width and container width, so a test can ask "at a 1024
// viewport with the sidebar open, how wide is this card?" or "is this word on screen in a 356 px
// roster?" about the REAL render, not about a copy of its class string.
//
// Only min-width variants exist in this codebase's responsive layer, and only these are modelled:
//   - viewport variants `sm: md: lg: xl: 2xl: navbar:` (tailwindcss/theme.css + index.css);
//   - container variants `@<size>:` (nearest ancestor container) and `@<size>/<name>:` (the named
//     ancestor), sizes from tailwindcss/theme.css `--container-*`.
// A container variant is only honoured when the element really has that container as an ANCESTOR
// (CSS container queries never query the element itself) — otherwise the test is told, loudly.
// The widths of containers are the test's inputs (`env.containers`, by name; '' = unnamed).

const REM = 16;

export const VIEWPORT_MIN: Record<string, number> = {
    sm: 40 * REM, md: 48 * REM, lg: 64 * REM, xl: 80 * REM, '2xl': 96 * REM, navbar: 60 * REM,
};

export const CONTAINER_MIN: Record<string, number> = {
    '3xs': 16 * REM, '2xs': 18 * REM, xs: 20 * REM, sm: 24 * REM, md: 28 * REM, lg: 32 * REM, xl: 36 * REM,
    '2xl': 42 * REM, '3xl': 48 * REM, '4xl': 56 * REM, '5xl': 64 * REM, '6xl': 72 * REM, '7xl': 80 * REM,
};

export interface LayoutEnv {
    /** The viewport width in px. */
    viewport: number;
    /** Container widths in px, by container name ('' for an unnamed `@container`). */
    containers: Record<string, number>;
}

type Condition =
    | { kind: 'base' }
    | { kind: 'viewport'; min: number }
    | { kind: 'container'; name: string | null; min: number };

interface Token { cond: Condition; utility: string }

function parseToken(raw: string): Token | null {
    // Only a single leading variant is modelled; anything else (hover:, focus:, aria-*, two
    // stacked variants) is not layout and is ignored.
    const colon = raw.indexOf(':');
    if (colon === -1) return { cond: { kind: 'base' }, utility: raw };
    const variant = raw.slice(0, colon);
    const utility = raw.slice(colon + 1);
    if (utility.includes(':') && !utility.startsWith('[')) return null;
    if (variant.startsWith('@')) {
        const [size, name] = variant.slice(1).split('/');
        const min = CONTAINER_MIN[size];
        if (min === undefined) return null;
        return { cond: { kind: 'container', name: name ?? null, min }, utility };
    }
    const vmin = VIEWPORT_MIN[variant];
    if (vmin === undefined) return null;
    return { cond: { kind: 'viewport', min: vmin }, utility };
}

const tokensOf = (el: Element): string[] => (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);

/** The container name(s) an element DECLARES (`@container` → '', `@container/roster` → 'roster'). */
function declaredContainer(el: Element): string | null {
    for (const t of tokensOf(el)) {
        if (t === '@container') return '';
        if (t.startsWith('@container/')) return t.slice('@container/'.length);
    }
    return null;
}

/** The width of the container a variant queries, from the element's real ancestors. */
function containerWidth(el: Element, name: string | null, env: LayoutEnv): number {
    for (let a = el.parentElement; a; a = a.parentElement) {
        const declared = declaredContainer(a);
        if (declared === null) continue;
        if (name === null || declared === name) {
            const px = env.containers[declared];
            if (typeof px !== 'number') throw new Error(`containerLayout: no width given for container "${declared || '(unnamed)'}"`);
            return px;
        }
    }
    throw new Error(`containerLayout: a @…${name ? `/${name}` : ''} variant with no such container among the element's ancestors`);
}

function applies(el: Element, cond: Condition, env: LayoutEnv): boolean {
    if (cond.kind === 'base') return true;
    if (cond.kind === 'viewport') return env.viewport >= cond.min;
    return containerWidth(el, cond.name, env) >= cond.min;
}

/** Stylesheet order: base first, then viewport variants by size, then container variants by size. */
const orderOf = (c: Condition): number =>
    c.kind === 'base' ? 0 : c.kind === 'viewport' ? 1e6 + c.min : 2e6 + c.min;

/**
 * The winning utility of one family on this element at `env` (the last applicable one in
 * stylesheet order), or null when the element carries none.
 */
export function resolveUtility(el: Element, env: LayoutEnv, inFamily: (utility: string) => boolean): string | null {
    const candidates = tokensOf(el)
        .map(parseToken)
        .filter((t): t is Token => t !== null && inFamily(t.utility))
        .sort((a, b) => orderOf(a.cond) - orderOf(b.cond));
    let winner: string | null = null;
    for (const t of candidates) if (applies(el, t.cond, env)) winner = t.utility;
    return winner;
}

const DISPLAY = new Set(['hidden', 'block', 'inline', 'inline-block', 'flex', 'inline-flex', 'grid', 'inline-grid', 'contents', 'table']);

/**
 * Whether a sighted user sees the element at `env`: neither it nor any ancestor up to (and
 * including) `root` is `display: none` or visually hidden (`sr-only`).
 */
export function isShownAt(el: Element, env: LayoutEnv, root: Element): boolean {
    for (let a: Element | null = el; a; a = a.parentElement) {
        if (resolveUtility(a, env, (u) => DISPLAY.has(u)) === 'hidden') return false;
        if (resolveUtility(a, env, (u) => u === 'sr-only' || u === 'not-sr-only') === 'sr-only') return false;
        if (a === root) return true;
    }
    return true;
}

/**
 * The column tracks of a grid at `env`: `grid-cols-N` → N equal `1fr`; `grid-cols-[a_b]` → the
 * listed tracks; none → one track (a grid with no template is one column).
 */
export function gridTracksAt(el: Element, env: LayoutEnv): string[] {
    const u = resolveUtility(el, env, (x) => x.startsWith('grid-cols-'));
    if (u === null || u === 'grid-cols-none') return ['1fr'];
    const rest = u.slice('grid-cols-'.length);
    if (/^\d+$/.test(rest)) return Array.from({ length: Number(rest) }, () => '1fr');
    if (rest.startsWith('[') && rest.endsWith(']')) return rest.slice(1, -1).split('_');
    throw new Error(`containerLayout: unmodelled grid template "${u}"`);
}

/**
 * Track widths for `width` px of grid with `gap` px between tracks. Fixed tracks (`Npx`,
 * `minmax(0,Npx)`) take their size first (capped by the room there is); `1fr` / `minmax(0,1fr)`
 * share what is left equally.
 */
export function trackWidths(tracks: string[], width: number, gap: number): number[] {
    const room = width - gap * (tracks.length - 1);
    const fixedPx = (t: string): number | null => {
        const m = /^(?:minmax\(0,)?(\d+(?:\.\d+)?)px\)?$/.exec(t);
        return m ? Number(m[1]) : null;
    };
    const isFr = (t: string) => /^(?:minmax\(0,)?1fr\)?$/.test(t);
    let left = room;
    const out = tracks.map((t) => {
        const px = fixedPx(t);
        if (px === null) return NaN;
        const taken = Math.min(px, Math.max(0, left));
        left -= taken;
        return taken;
    });
    const frCount = tracks.filter(isFr).length;
    return out.map((w, i) => {
        if (!Number.isNaN(w)) return w;
        if (!isFr(tracks[i])) throw new Error(`containerLayout: unmodelled track "${tracks[i]}"`);
        return Math.max(0, left) / frCount;
    });
}
