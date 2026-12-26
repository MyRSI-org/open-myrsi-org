/**
 * The document's own code and first faces, named in its head (api/index.ts). A browser finds the entry chunk in index.html and
 * only once that has run the app's, then the first page's: the server already knows which host and page it is, so it names all
 * three at once. Likewise a font file is only asked for once the stylesheet has loaded and laid out text that uses it: the faces
 * a document paints first are named up front, so its first words draw in their own face rather than swapping into it.
 *
 * Read from Vite's manifest (`build.manifest`), which belongs to the same build as index.html. A missing or unreadable one, or
 * a source it does not know, names nothing: the page loads as it would without.
 */

/** One chunk of dist/.vite/manifest.json; a key is a source path or a shared chunk's name. */
export interface ManifestChunk { file?: unknown; imports?: unknown }
export type BuildManifest = Record<string, ManifestChunk>;

const PUBLIC_FRAME = 'components/landing/PublicFrame.tsx';

/** The sources a kind of document is about to run, beyond the entry (which index.html names itself). */
export const PRELOAD_SOURCES = {
    /** A tenant document that carries the session cookie: the dashboard and the member's home. */
    home: ['DashboardApp.tsx', 'components/views/operations/DashboardView.tsx'],
    /** A tenant document that carries none: the dashboard's gate chain and the front door. */
    door: ['DashboardApp.tsx', 'components/public/OrgPublicPage.tsx'],
    portal: ['CustomerPortalApp.tsx'],
    /** The apex's front page and its public pages, each its own, and the frame App.tsx draws while one loads. */
    landing: ['LandingPage.tsx', PUBLIC_FRAME],
    news: ['components/landing/news/NewsFeedPage.tsx', PUBLIC_FRAME],
    newsPost: ['components/landing/news/NewsPostPage.tsx', PUBLIC_FRAME],
    roadmap: ['components/landing/roadmap/RoadmapPage.tsx', PUBLIC_FRAME],
    orgs: ['components/landing/orgs/PublicOrgsPage.tsx', PUBLIC_FRAME],
    legal: ['LegalPages.tsx', PUBLIC_FRAME],
} as const;
export type PreloadFace = keyof typeof PRELOAD_SOURCES;

/** A self-hosted face (index.css, @fontsource), latin subset only: what an English page draws its first words in. */
const face = (family: 'space-grotesk' | 'jetbrains-mono', weight: 400 | 500 | 600 | 700): string =>
    `node_modules/@fontsource/${family}/files/${family}-latin-${weight}-normal.woff2`;

/** The surface's public pages open on a masthead: a bold headline, body copy, the mono eyebrow. */
const PUBLIC_PAGE_FACES = [face('space-grotesk', 700), face('space-grotesk', 400), face('jetbrains-mono', 500)] as const;

/**
 * The faces each kind of document paints above the fold, at most three (each preload competes with the code for the first
 * round trips). The console (styles/surfaces.css `[data-surface]`): body 400, headings 600, the mono figures 500. A kind not
 * named here preloads no face.
 */
export const PRELOAD_FONTS: Partial<Record<PreloadFace, readonly string[]>> = {
    home: [face('space-grotesk', 400), face('space-grotesk', 600), face('jetbrains-mono', 500)],
    landing: PUBLIC_PAGE_FACES,
    news: PUBLIC_PAGE_FACES,
    roadmap: PUBLIC_PAGE_FACES,
    orgs: PUBLIC_PAGE_FACES,
    /** The article: its headline, its prose, and the mono date line at 400. */
    newsPost: [face('space-grotesk', 700), face('space-grotesk', 400), face('jetbrains-mono', 400)],
};

/** The apex page an address is (App.tsx's own table), or null for one that preloads nothing (Not Found, the kit). */
export function apexFaceOf(path: string): PreloadFace | null {
    if (path === '/') return 'landing';
    if (path === '/news') return 'news';
    if (/^\/news\/[a-z0-9][a-z0-9-]{0,31}$/.test(path)) return 'newsPost';
    if (path === '/roadmap') return 'roadmap';
    if (path === '/orgs') return 'orgs';
    if (path === '/terms' || path === '/privacy' || path === '/disclaimers') return 'legal';
    return null;
}

const ENTRY = 'index.html';
/** A chunk as our build names it, never a path or a quote. */
const ASSET_RE = /^assets\/[A-Za-z0-9_.-]+\.js$/;
/** A font file as our build names it. */
const FONT_RE = /^assets\/[A-Za-z0-9_.-]+\.woff2$/;

export function parseManifest(json: string | null): BuildManifest | null {
    if (!json) return null;
    try {
        const parsed: unknown = JSON.parse(json);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as BuildManifest : null;
    } catch {
        return null;
    }
}

/** A chunk's keys and every chunk it imports statically, however deep. */
function closureOf(manifest: BuildManifest, from: string, into: Set<string>): void {
    const todo = [from];
    while (todo.length > 0) {
        const key = todo.pop()!;
        if (into.has(key) || !Object.hasOwn(manifest, key)) continue;
        into.add(key);
        const { imports } = manifest[key];
        if (Array.isArray(imports)) for (const next of imports) if (typeof next === 'string') todo.push(next);
    }
}

/** The `<link rel="modulepreload">` lines for a face: its closure less the entry's. Empty when the manifest cannot say. */
export function preloadLinks(manifest: BuildManifest | null, face: PreloadFace): string {
    if (!manifest) return '';
    const named = new Set<string>();
    closureOf(manifest, ENTRY, named);
    if (named.size === 0) return '';
    const wanted = new Set<string>();
    for (const source of PRELOAD_SOURCES[face]) closureOf(manifest, source, wanted);
    const lines: string[] = [];
    for (const key of wanted) {
        const { file } = manifest[key];
        if (!named.has(key) && typeof file === 'string' && ASSET_RE.test(file)) lines.push(`<link rel="modulepreload" crossorigin href="/${file}">`);
    }
    return lines.join('\n');
}

/**
 * The `<link rel="preload" as="font">` lines for a face's first faces, each as the build named it. `crossorigin` is required
 * even same-origin (a font is always fetched in CORS mode; without it the preload is fetched twice). Empty when the manifest
 * cannot say.
 */
export function fontPreloadLinks(manifest: BuildManifest | null, face: PreloadFace): string {
    if (!manifest) return '';
    const lines: string[] = [];
    for (const source of PRELOAD_FONTS[face] ?? []) {
        const file = Object.hasOwn(manifest, source) ? manifest[source].file : undefined;
        if (typeof file === 'string' && FONT_RE.test(file)) lines.push(`<link rel="preload" as="font" type="font/woff2" crossorigin href="/${file}">`);
    }
    return lines.join('\n');
}

/** Everything a face's document names in its head: its faces first (the first paint waits on them), then its code. */
export function documentPreloads(manifest: BuildManifest | null, face: PreloadFace): string {
    return [fontPreloadLinks(manifest, face), preloadLinks(manifest, face)].filter(Boolean).join('\n');
}
