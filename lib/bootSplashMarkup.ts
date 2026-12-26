/**
 * The cold boot's one node: the server paints it into a tenant's document (api/index.ts) and React adopts it
 * (components/shared/BootSplash.tsx), so it is drawn once and never redrawn until the shell or the door paints. Where no server
 * painted it (dev, the plain document) React draws this same markup. Imports nothing: the server and the browser both read it.
 *
 * Every colour is a console token with the console's own value as its fallback, so an org's accent (the __org_theme__ rule)
 * reaches all of it from the first frame. The waits are honest: at BOOT_SLOW_MS from navigation start a line and Try again,
 * at BOOT_GIVE_UP_MS a boot read still in flight is ended (contexts/SessionContext.tsx) and the node becomes the error state.
 */
export const BOOT_SPLASH_ID = '__boot_splash__';
/** From navigation start: the line that says the wait is long, with Try again. */
export const BOOT_SLOW_MS = 6_000;
/** From navigation start, never under BOOT_GIVE_UP_MS - BOOT_SLOW_MS after it was sent: a boot read in flight is ended and the node
 *  says it could not reach the org. */
export const BOOT_GIVE_UP_MS = 12_000;

export type BootSplashState = 'loading' | 'slow' | 'error';

export interface BootSplashInput {
    /** The org's name as it wrote it; empty draws no name. */
    name?: string;
    /** The org's logo; empty or a platform default draws the platform mark. */
    iconUrl?: string;
    /** The product version label (lib/version.ts APP_VERSION_LABEL). */
    version: string;
    /** The build id (lib/deployId.ts, window.__BUILD_ID__), for the error's copyable line. */
    build?: string;
    /** Back from Discord with a code: the status says so. */
    signingIn?: boolean;
    /** The accent's fallback before the stylesheet: the org's validated #rrggbb, else the console's. */
    accent?: string;
    /** No surface root is above the node (no server body attribute): the node is its own console root. */
    surfaceRoot?: boolean;
    /** Painted by the server: React adopts it instead of drawing its own. */
    adopt?: boolean;
    state?: BootSplashState;
    /** The service worker's offline page (api/sw.ts): the error state in its own words, and Try again a plain link that loads
     *  the address again, because that page runs no script. */
    offline?: boolean;
    /**
     * The console ground the node is drawn for (lib/ground.ts). Light: a node that is its own root carries `data-ground="light"`
     * (the light block in styles/surfaces.css matches it), and every token's fallback is the light ground's own, for a page with no
     * stylesheet (the offline page). Dark (the default) is the node as it always was. The server's tenant node needs none: it
     * stands in <body>, whose ground the server and the body script set.
     */
    ground?: 'dark' | 'light';
}

/** The logos the platform stands in with: the node draws its own mark instead (the SSR default, the data seed). */
const PLATFORM_ICONS = new Set(['/icon.svg', '/media/cross-swords.png']);
export const hasOrgLogo = (iconUrl: string | undefined): iconUrl is string => !!iconUrl && !PLATFORM_ICONS.has(iconUrl);

const HEX = /^#[0-9a-f]{6}$/i;
const CONSOLE_ACCENT = '#4cc3f5';

export function escapeBootHtml(value: string): string {
    return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** The attributes a state carries on the node: the server's markup and the browser's adoption set the same ones. */
export function bootStateAttrs(state: BootSplashState): Record<'data-state' | 'role' | 'aria-live' | 'aria-busy', string> {
    return state === 'error'
        ? { 'data-state': 'error', role: 'alert', 'aria-live': 'assertive', 'aria-busy': 'false' }
        : { 'data-state': state, role: 'status', 'aria-live': 'polite', 'aria-busy': 'true' };
}

export const bootStatusWords = (signingIn: boolean | undefined): string => (signingIn ? 'SIGNING YOU IN' : 'CONNECTING');
export const BOOT_SLOW_WORDS = 'This is taking longer than usual.';
export const bootErrorTitle = (name: string | undefined): string => (name ? `We couldn't reach ${name}.` : "We couldn't connect.");
export const BOOT_ERROR_BODY = 'Nothing was changed. Check your connection and try again.';
export const BOOT_RETRY_WORDS = 'Try again';
export const BOOT_OFFLINE_TITLE = "You're offline.";
export const BOOT_OFFLINE_BODY = 'Nothing was changed.';

/** The copyable line the error carries: the version, the build and when it gave up (UTC). */
export function bootReportLine(version: string, build: string | undefined, at: Date): string {
    const when = `${at.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
    return [version, build ? `build ${build}` : null, when].filter(Boolean).join(' · ');
}

/**
 * Try again: the one cache-busted reload (public/pwa-init.js strips `_r` on the next boot), without a Discord code that was
 * already spent. BOOT_SPLASH_SCRIPT writes the same address in the document.
 */
export function bootRetryHref(href: string, nowMs: number): string {
    const u = new URL(href);
    u.searchParams.delete('code');
    u.searchParams.delete('state');
    u.searchParams.set('_r', nowMs.toString(36));
    return u.toString();
}

// The platform mark: the MyRSI glyph as the app icon draws it (public/icon.svg, lib/pwaIcons.ts), on the plate's own gradient, drawn
// inline (no icon font is needed before the first frame).
const MARK = '<svg class="bs-mark" viewBox="0 0 100 100" width="56" height="56" fill="none" stroke="currentColor" stroke-width="7.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">'
    + '<g transform="translate(50 50) scale(0.758) translate(-50 -49.5)"><polygon points="50,20 79,34.5 50,49 21,34.5" fill="currentColor"/>'
    + '<polyline points="21,49.5 50,64 79,49.5"/><polyline points="21,64.5 50,79 79,64.5"/></g></svg>';

/**
 * Each token's fallback, per ground: the console's own values (styles/surfaces.css, the dark console root and the light block;
 * tests/bootSplash.test.tsx holds them equal), for a page that has no stylesheet. The accent's is the input's, or the console's.
 */
export const BOOT_TOKEN_FALLBACKS = {
    dark: {
        'accent-soft': 'rgb(41 168 224 / 0.12)', ground: '#060a12', ink: '#e8eef9', panel: '#0a1120', line: '#1a2740',
        'brand-2': '#31b6ee', 'brand-deep': '#1180c2', 'on-brand': '#04121c', well: '#101a2c', dim: '#7086a8', mute: '#93a3bd',
        'on-accent': '#04121c', faint: '#5f7192', accent: CONSOLE_ACCENT,
    },
    light: {
        'accent-soft': 'rgb(76 195 245 / 0.12)', ground: '#eef1f6', ink: '#131a26', panel: '#ffffff', line: '#d3dbe6',
        'brand-2': '#79d5ff', 'brand-deep': '#0096c6', 'on-brand': '#04070d', well: '#e8ecf2', dim: '#536076', mute: '#475362',
        'on-accent': '#ffffff', faint: '#5b697f', accent: '#006587',
    },
} as const;
type BootToken = Exclude<keyof typeof BOOT_TOKEN_FALLBACKS.dark, 'accent'>;

function styles(accent: string, ground: 'dark' | 'light'): string {
    const S = `#${BOOT_SPLASH_ID}`;
    const fallbacks = BOOT_TOKEN_FALLBACKS[ground];
    const t = (name: BootToken | 'accent', fallback?: string) => `var(--sf-${name},${fallback ?? fallbacks[name]})`;
    return [
        `${S}{position:fixed;inset:0;z-index:9999;box-sizing:border-box;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100dvh;padding:env(safe-area-inset-top) 16px env(safe-area-inset-bottom);background:radial-gradient(ellipse at 50% 0%,${t('accent-soft')},transparent 60%),${t('ground')};color:${t('ink')};font-family:var(--font-sans,'Space Grotesk',ui-sans-serif,system-ui,sans-serif);text-align:center;-webkit-font-smoothing:antialiased;transition:opacity var(--dur-fast,140ms) var(--ease-exit,cubic-bezier(0.4,0,1,1))}`,
        `${S}[data-leaving]{opacity:0;pointer-events:none}`,
        `${S} p{margin:0}`,
        `${S} .bs-sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}`,
        `${S} .bs-plate{box-sizing:border-box;width:56px;height:56px;border-radius:14px;display:flex;align-items:center;justify-content:center;flex:none}`,
        `${S}[data-icon=logo] .bs-plate{padding:8px;background:${t('panel')};border:1px solid ${t('line')}}`,
        `${S}[data-icon=mark] .bs-plate{background:linear-gradient(150deg,${t('brand-2')},${t('brand-deep')});color:${t('on-brand')}}`,
        `${S}[data-icon=mark] .bs-logo,${S}[data-icon=logo] .bs-mark{display:none}`,
        `${S} .bs-logo{width:100%;height:100%;object-fit:contain}`,
        `${S} .bs-load{display:flex;flex-direction:column;align-items:center}`,
        `${S} .bs-name{margin-top:16px;max-width:min(320px,100%);font-weight:600;font-size:20px;line-height:1.25;color:${t('ink')};display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}`,
        `${S} .bs-track{margin-top:20px;width:160px;height:3px;border-radius:2px;background:${t('well')};overflow:hidden}`,
        `${S} .bs-bar{width:44%;height:100%;border-radius:2px;background:${t('accent', accent)};animation:bs-sweep 1.4s ease-in-out infinite}`,
        `${S} .bs-status{margin-top:14px;font-family:var(--font-mono,'JetBrains Mono',ui-monospace,monospace);font-weight:500;font-size:11px;line-height:1;letter-spacing:0.16em;color:${t('dim')}}`,
        `${S} .bs-slow,${S} .bs-err{display:none;flex-direction:column;align-items:center}`,
        `${S}[data-state=slow] .bs-slow,${S}[data-state=error] .bs-err{display:flex}`,
        `${S}[data-state=error] .bs-load,${S}[data-state=error] .bs-sr{display:none}`,
        `${S} .bs-slow{margin-top:24px;gap:12px;font-size:14px;line-height:1.5;color:${t('mute')}}`,
        `${S} .bs-err{margin-top:20px;gap:10px;max-width:min(420px,100%)}`,
        `${S} .bs-err-title{font-weight:600;font-size:34px;line-height:1.15;color:${t('ink')};overflow-wrap:anywhere}`,
        `${S} .bs-err-body{font-size:14px;line-height:1.5;color:${t('mute')}}`,
        `${S} .bs-retry{box-sizing:border-box;min-height:44px;padding:0 20px;margin-top:6px;border:0;border-radius:8px;background:${t('accent', accent)};color:${t('on-accent')};font:inherit;font-weight:600;font-size:14px;cursor:pointer}`,
        `${S} a.bs-retry{display:inline-flex;align-items:center;justify-content:center;text-decoration:none}`,
        `${S} .bs-retry:focus-visible{outline:2px solid ${t('accent', accent)};outline-offset:3px}`,
        `${S} .bs-report{margin-top:10px;font-family:var(--font-mono,'JetBrains Mono',ui-monospace,monospace);font-size:11px;line-height:1.5;color:${t('faint')};user-select:all;-webkit-user-select:all}`,
        '@keyframes bs-sweep{from{transform:translateX(-100%)}to{transform:translateX(260%)}}',
        // It folds to a still bar under either Reduce motion.
        `${S}[data-state=error] .bs-bar{animation:none}`,
        `@media (prefers-reduced-motion:reduce){${S} .bs-bar{animation:none!important}${S}{transition:none!important}}`,
        `:root[data-motion=reduce] ${S} .bs-bar{animation:none!important}:root[data-motion=reduce] ${S}{transition:none!important}`,
    ].join('');
}

/** The node's markup, every value escaped. */
export function bootSplashMarkup(input: BootSplashInput): string {
    const name = (input.name ?? '').trim();
    const safeName = escapeBootHtml(name);
    const ground = input.ground === 'light' ? 'light' : 'dark';
    const accent = input.accent && HEX.test(input.accent) ? input.accent.toLowerCase() : BOOT_TOKEN_FALLBACKS[ground].accent;
    const logo = hasOrgLogo(input.iconUrl) ? input.iconUrl : null;
    const state = input.state ?? 'loading';
    const attrs = Object.entries(bootStateAttrs(state)).map(([k, v]) => ` ${k}="${v}"`).join('');
    const status = `${bootStatusWords(input.signingIn)} · ${escapeBootHtml(input.version)}`;
    const report = escapeBootHtml([input.version, input.build ? `build ${input.build}` : null].filter(Boolean).join(' · '));
    return `<div id="${BOOT_SPLASH_ID}" data-boot-splash=""${input.adopt ? ' data-boot-ssr=""' : ''}${input.surfaceRoot ? ' data-surface="console"' : ''}${input.surfaceRoot && ground === 'light' ? ' data-ground="light"' : ''} data-icon="${logo ? 'logo' : 'mark'}"${attrs}>`
        + `<style>${styles(accent, ground)}</style>`
        + `<p class="bs-sr">${name ? `Loading ${safeName}` : 'Loading'}</p>`
        + `<div class="bs-plate" aria-hidden="true">${logo ? `<img class="bs-logo" src="${escapeBootHtml(logo)}" alt="">` : ''}${MARK}</div>`
        + `<div class="bs-load" aria-hidden="true">${name ? `<p class="bs-name">${safeName}</p>` : ''}<div class="bs-track"><div class="bs-bar"></div></div><p class="bs-status">${status}</p></div>`
        + `<div class="bs-slow"><p>${BOOT_SLOW_WORDS}</p><button type="button" class="bs-retry" data-boot-retry="">${BOOT_RETRY_WORDS}</button></div>`
        + `<div class="bs-err"><p class="bs-err-title">${input.offline ? BOOT_OFFLINE_TITLE : escapeBootHtml(bootErrorTitle(name))}</p><p class="bs-err-body">${input.offline ? BOOT_OFFLINE_BODY : BOOT_ERROR_BODY}</p>`
        + (input.offline ? `<a class="bs-retry" href="">${BOOT_RETRY_WORDS}</a>` : `<button type="button" class="bs-retry" data-boot-retry="">${BOOT_RETRY_WORDS}</button>`)
        + `<p class="bs-report" data-boot-report="">${report}</p></div>`
        + '</div>';
}

/**
 * The server's script after the node (nonce'd by api/index.ts): before the app's code has run, a logo that fails falls back to
 * the mark, the line comes at BOOT_SLOW_MS from navigation start, and Try again reloads (bootRetryHref's address). The app's
 * adoption reads `data-boot-wired` and does not wire it twice.
 */
export const BOOT_SPLASH_SCRIPT = `(function(){var n=document.getElementById(${JSON.stringify(BOOT_SPLASH_ID)});if(!n)return;n.setAttribute('data-boot-wired','');`
    + `var i=n.querySelector('img');if(i)i.addEventListener('error',function(){n.setAttribute('data-icon','mark')});`
    + `n.addEventListener('click',function(e){var b=e.target&&e.target.closest&&e.target.closest('[data-boot-retry]');if(!b)return;`
    + `try{var u=new URL(location.href);u.searchParams.delete('code');u.searchParams.delete('state');u.searchParams.set('_r',Date.now().toString(36));location.replace(u.toString())}catch(x){location.reload()}});`
    + `var w=${BOOT_SLOW_MS}-(typeof performance!=='undefined'&&performance.now?performance.now():0);`
    + `setTimeout(function(){if(n.getAttribute('data-state')==='loading'){n.setAttribute('data-state','slow')}},w>0?w:0)})()`;

/**
 * The member's own Reduce motion (lib/motion.ts MOTION_STORE, MOTION_ATTR) on <html> before the stylesheets, so the boot's sweep
 * never starts for a member who asked for less motion. First in a tenant's head (api/index.ts), nonce'd.
 */
export const MOTION_HEAD_SCRIPT = `try{if(localStorage.getItem('myrsi.motion.v1')==='reduce')document.documentElement.setAttribute('data-motion','reduce')}catch(e){}`;

/**
 * The member's own ground (lib/ground.ts GROUND_STORE, GROUND_ATTR) on <body> before anything in it is parsed, the boot's node
 * included, so a light choice never shows a dark frame (nor a dark choice a light one). The server writes the organisation's
 * ground on <body> (api/index.ts); this script, the FIRST child of <body> on a member's document (one that carries the session
 * cookie), nonce'd, puts the member's own over it, with the browser's parts (`color-scheme`) and the status bar where it is the
 * house default (lib/themeGround.ts HOUSE_CHROME_ATTR; the chrome literals are THEME_CHROME_LIGHT and THEME_CHROME,
 * tests/groundChoice.test.tsx holds them equal). <head> is too early: there is no <body> to mark yet. No choice: nothing moves.
 */
export const GROUND_BODY_SCRIPT = `try{var g=localStorage.getItem('myrsi.ground.v1');if(g==='light'||g==='dark'){var b=document.body;`
    + `if(g==='light')b.setAttribute('data-ground','light');else b.removeAttribute('data-ground');`
    + `var s=document.querySelector('meta[name="color-scheme"]');if(s)s.setAttribute('content',g);`
    + `var c=document.querySelector('meta[name="theme-color"][data-house-chrome]');if(c)c.setAttribute('content',g==='light'?'#ffffff':'#080d18')}}catch(e){}`;

/** The node leaves: a short fade (none under Reduce motion), then it is gone. Idempotent; safe where there is no node. */
export function removeBootSplash(doc: Document | undefined = typeof document === 'undefined' ? undefined : document, fade = false): void {
    const el = doc?.getElementById(BOOT_SPLASH_ID);
    if (!el) return;
    if (!fade) { el.remove(); return; }
    if (el.hasAttribute('data-leaving')) return;
    el.setAttribute('data-leaving', '');
    el.removeAttribute('aria-busy');
    setTimeout(() => el.remove(), 160);
}
