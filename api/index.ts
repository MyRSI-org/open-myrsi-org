
import { Request, Response } from 'express';
import { resolveContext } from '../lib/context.js';
import { DASHBOARD_LIGHT_LIVE, HOUSE_CHROME_ATTR, ORG_GROUND_ATTR, THEME_GROUND, orgGroundOf, themeChromeOf, type ConsoleGround } from '../lib/themeGround.js';
import { readDocumentSettings } from '../lib/db/publicCaches.js';
import { readSessionCookie } from '../lib/sessionCookie.js';
import { getPlatformSettings, getPublicPageCached } from '../lib/db.js';
import { publicAddress } from '../lib/installation.js';
import type { PublicPageOffProjection, PublicPageResponse } from '../types.js';
import { normalizeHexColor } from '../lib/color.js';
import { orgThemeCss } from '../lib/orgTheme.js';
import { APP_VERSION_LABEL } from '../lib/version.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { log as baseLog } from '../lib/log.js';
import { DEPLOY_ID } from '../lib/deployId.js';
import { aboutPlainOf, plainOfSafeHtml, sharePreviewOf } from '../lib/brandIdentity.js';
import { MAINTENANCE_READ_BOUND_MS } from '../lib/maintenanceAdmin.js';
import { maintenancePhase, withinMs } from '../lib/maintenanceWindow.js';
import { BOOT_READ_SCRIPT } from '../lib/bootRead.js';
import { BOOT_SPLASH_SCRIPT, GROUND_BODY_SCRIPT, MOTION_HEAD_SCRIPT, bootSplashMarkup, hasOrgLogo } from '../lib/bootSplashMarkup.js';
import { HOUSE_HEAD_ICON_LINKS } from '../lib/pwaIcons.js';
import { documentPreloads, parseManifest, type PreloadFace } from '../lib/bootPreload.js';
import { requestHostOf } from '../lib/requestHost.js';

const log = baseLog.child({ module: 'api.index' });

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// Compiled location: dist-server/api/index.js → up two levels to reach project root, then into dist/
const distPath = path.resolve(__dirname, '../../dist');

// Read index.html from disk once at startup — always fresh after redeployment
let cachedIndexHtml: string | null = null;
function getIndexHtml(): string {
    if (!cachedIndexHtml) {
        cachedIndexHtml = fs.readFileSync(path.join(distPath, 'index.html'), 'utf-8');
    }
    return cachedIndexHtml;
}

// The build's manifest, read once beside index.html (the same build). Absent or unreadable: nothing is named.
const preloadHeads = new Map<PreloadFace, string>();
function getPreloadLinks(face: PreloadFace): string {
    let links = preloadHeads.get(face);
    if (links === undefined) {
        let json: string | null = null;
        try { json = fs.readFileSync(path.join(distPath, '.vite', 'manifest.json'), 'utf-8'); } catch { /* a build without one */ }
        links = documentPreloads(parseManifest(json), face);
        preloadHeads.set(face, links);
    }
    return links;
}

function escapeHtml(str: string): string {
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
              .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** The HTML is never kept: not by the browser, not at the edge, so a deploy can't leave stale chunk references behind it. */
function neverStored(res: Response): void {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('CDN-Cache-Control', 'no-store');
    // Highest-precedence Cloudflare directive: beats CDN-Cache-Control.
    res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');
}

/** The v16 console ground and accent (styles/surfaces.css [data-surface='console']): the browser's theme colour where an
 * organisation sets none (DashboardApp and index.html carry the same ground), and the boot splash's accent fallback. */
const V16_GROUND = THEME_GROUND;
const V16_ACCENT = '#4cc3f5';
/** The card picture of a shared link where the organisation set none: this server's own copy, by its full address, as a card needs. */
export const PLATFORM_OG_IMAGE = `${publicAddress() ?? ''}/media/myrsi_org.png`;

export default async function handler(req: Request, res: Response) {
    // The closed page must load on a database that is moving, and this document is what asks for its boot. So while the phase is
    // closed every read below answers inside the close's bound or counts as failed. The settings read is bounded itself.
    let closed = false;
    try {
        const platformSettings = await getPlatformSettings();
        closed = maintenancePhase(platformSettings, Date.now()) === 'closed';
        const inTime = <T>(read: PromiseLike<T>): PromiseLike<T> => (closed ? withinMs(read, MAINTENANCE_READ_BOUND_MS) : read);

        // 1. Resolve Context (Tenant vs Portal)
        const ctx = await inTime(resolveContext(req));

        // 2. Determine meta values
        let title: string;
        let description: string;
        let image: string;
        let themeColor: string;
        let orgAccent: string | null = null;
        // A tenant's own ground (Branding › Colour): its document's from the first byte, until a member's own choice is put over it.
        // Dark while the dashboard's light ground is held (lib/themeGround.ts DASHBOARD_LIGHT_LIVE).
        let orgGround: ConsoleGround = 'dark';
        // The status bar is the house default (the org set no colour of its own), so the member's ground may move it.
        let houseChrome = false;
        let siteName: string;
        // `linkIconUrl` is used for <link rel="icon"> / apple-touch-icon — the
        // browser tab + PWA-install glyph. Admins may override it via the OG
        // faviconUrl (typically a small square PNG sized for tabs). Null: the MyRSI
        // set (lib/pwaIcons.ts), where the org has no icon or carries a platform stand-in.
        //
        // `splashIconUrl` is used for the boot splash <img> + window.__BRANDING__.
        // The splash is a large hero treatment, so it should use the org's
        // proper Logo URL (brandingConfig.iconUrl) and never the favicon
        // override — even if an admin set a tiny tab-sized favicon, we still
        // want the full org logo on the loading screen.
        let linkIconUrl: string | null;
        let splashIconUrl: string;
        // The splash's name: the org's own, never the 'Dashboard' stand-in the title and site name fall back to.
        let splashName = '';
        // The address in a shared link's card: the server's own, never one a request's Host header can choose.
        const ogUrl = publicAddress();

        // The front door's page (step 4b), for a visitor's document only: read by the org the context resolved, beside the
        // settings below. A document that CARRIES the session cookie skips it: a member never sees the door, and where the
        // boot finds no member the client asks for the page itself (lib/publicPageRead.ts). The cookie's presence is a hint:
        // it grants nothing, changes no data, and decides only what is NOT built. A close's document is as it always was.
        const carriesSession = !closed && readSessionCookie(req.headers.cookie) !== null;
        const readPublicPage = async (slug: string): Promise<PublicPageResponse | null> => {
            try {
                return (await inTime(getPublicPageCached(slug, ctx.organizationId)))?.page ?? null;
            } catch (e) {
                log.warn('public page projection failed; injecting nothing', { err: e });
                return null;
            }
        };
        const publicPageRead = ctx.type === 'TENANT' && ctx.slug && !ctx.suspended && !carriesSession ? readPublicPage(ctx.slug) : null;

        {
            // Tenant or Portal: fetch from DB
            const config = await inTime(readDocumentSettings(ctx.organizationId));
            const og = config.openGraphConfig || {};
            const branding = config.brandingConfig || {};
            // The public page's own projection is read in step 4b through getPublicPageData
            // (which refuses a suspended/deleted org itself) — not from this settings read.

            // A SUSPENDED org keeps its name (the door under ORG OFFLINE wears it) but none of its
            // own words or picture: no Open Graph title, description or image, so a shared link
            // does not go on advertising an org the platform has suspended.
            const suspendedTenant = ctx.type === 'TENANT' && ctx.suspended === true;
            // The ONE fallback chain a shared link follows (lib/brandIdentity.ts sharePreviewOf, as the Link preview tab draws
            // it): the About's start and the banner only while the page is published, then the tagline. They come from the
            // door's own projection (step 4b, begun above), read for a visitor's document only: a crawler carries no session
            // cookie, and a member's document keeps the Open Graph words or the name. Never a second read of the page's blob.
            const door = ctx.type === 'TENANT' && !suspendedTenant && publicPageRead ? await publicPageRead : null;
            // The About as the door carries it: a formatted one as safe HTML (`blurbHtml`), a legacy plain one as `blurb`.
            const share = sharePreviewOf({
                og: suspendedTenant ? {} : og,
                identity: {
                    name: typeof branding.name === 'string' ? branding.name : '',
                    motto: door && typeof door.motto === 'string' ? door.motto : '',
                    heroImageUrl: door?.enabled === true ? door.heroImageUrl : '',
                    aboutPlain: door?.enabled === true ? (aboutPlainOf(door.blurb) || plainOfSafeHtml(door.blurbHtml)) : '',
                },
                published: door?.enabled === true,
                platformImage: PLATFORM_OG_IMAGE,
            });
            title = share.title || 'Operations Dashboard';
            description = share.description;
            image = share.image;
            // A tenant's status bar is the console's chrome on its ground (the shell's bar), the portal's the ground, where the org
            // sets none. The org's own ground is read whether or not it uses its own accent (lib/orgTheme.ts doorThemeOf), and only
            // while the dashboard's light ground is live (lib/themeGround.ts DASHBOARD_LIGHT_LIVE): held, every tenant document is dark.
            if (ctx.type === 'TENANT' && DASHBOARD_LIGHT_LIVE) orgGround = orgGroundOf(config.themeConfig);
            const ownThemeColor = normalizeHexColor(og.themeColor) || normalizeHexColor(branding.themeColor);
            houseChrome = ctx.type === 'TENANT' && !ownThemeColor;
            themeColor = ownThemeColor || (ctx.type === 'TENANT' ? themeChromeOf(orgGround) : V16_GROUND);
            siteName = branding.name || 'Dashboard';
            const ownLinkIcon: unknown = og.faviconUrl || branding.iconUrl;
            linkIconUrl = typeof ownLinkIcon === 'string' && hasOrgLogo(ownLinkIcon) ? ownLinkIcon : null;
            splashIconUrl = branding.iconUrl || '/icon.svg';
            splashName = typeof branding.name === 'string' ? branding.name : '';
            // Per-org accent theme: any tenant that has opted in — a SUSPENDED org included,
            // because the door under the ORG OFFLINE refusal still wears the org's band and
            // colour. The theme is branding, not org data, and pickPublicThemeConfig already
            // deems it public-safe on the suspended boot.
            const themeCfg = config.themeConfig || {};
            orgAccent = (ctx.type === 'TENANT' && themeCfg.enabled === true) ? normalizeHexColor(themeCfg.accent) : null;
        }

        // 3. Read the static index.html from disk (avoids self-referential fetch through CDN
        //    which caused stale-cache issues where Cloudflare served old HTML with outdated chunk hashes)
        const protocol = req.headers['x-forwarded-proto'] || 'https';
        const host = requestHostOf(req);

        // The per-request CSP nonce (server.ts) goes on OUR script tags and no others: the build's own here, before any value
        // of an org's is in the document, and each tag this handler writes below as it is written. Never a stamp over the
        // finished document, which would hand it to whatever script a value had carried in. style="" attributes need none
        // (style-src is 'unsafe-inline'), and the plain document the two failure paths serve has no inline script.
        const cspNonce: string = res.locals.cspNonce || '';
        const nonced = cspNonce ? ` nonce="${cspNonce}"` : '';
        let html = getIndexHtml().replace(/<script\b/g, () => `<script${nonced}`);

        // 4. Inject Metadata via Regex Replacement

        const replaceTag = (htmlContent: string, tagType: string, attrName: string, attrValue: string, contentValue: string) => {
            const regex = new RegExp(`<${tagType}[^>]*${attrName}=["']${attrValue}["'][^>]*>`, 'i');
            const replacement = `<${tagType} ${attrName}="${attrValue}" content="${escapeHtml(contentValue)}" />`;

            // Use a function replacer so a `$` in the (admin-controlled) content can't be
            // interpreted as a String.replace special pattern ($&, $1, $$). escapeHtml
            // neutralizes < > " ' & but not $, so a string replacer would mangle output.
            if (regex.test(htmlContent)) {
                return htmlContent.replace(regex, () => replacement);
            }
            return htmlContent.replace('</head>', () => `${replacement}\n</head>`);
        };

        // Title
        html = html.replace(/<title>.*?<\/title>/i, () => `<title>${escapeHtml(title)}</title>`);

        // Standard Meta
        html = replaceTag(html, 'meta', 'name', 'description', description);
        html = replaceTag(html, 'meta', 'name', 'theme-color', themeColor);
        if (houseChrome) html = html.replace(/<meta name="theme-color" content="[^"]*"/, (tag) => `${tag} ${HOUSE_CHROME_ATTR}=""`);
        html = replaceTag(html, 'meta', 'name', 'apple-mobile-web-app-title', siteName);

        // Open Graph
        html = replaceTag(html, 'meta', 'property', 'og:title', title);
        html = replaceTag(html, 'meta', 'property', 'og:description', description);
        html = replaceTag(html, 'meta', 'property', 'og:image', image);
        html = replaceTag(html, 'meta', 'property', 'og:site_name', siteName);
        html = replaceTag(html, 'meta', 'property', 'og:url', ogUrl || `${protocol}://${host}`);

        // Twitter Card
        html = replaceTag(html, 'meta', 'name', 'twitter:card', 'summary_large_image');
        html = replaceTag(html, 'meta', 'name', 'twitter:title', title);
        html = replaceTag(html, 'meta', 'name', 'twitter:description', description);
        html = replaceTag(html, 'meta', 'name', 'twitter:image', image);

        // Force Dynamic Manifest: Replace any existing manifest link to point to the API directly
        // This bypasses the static manifest.json file which often takes precedence over rewrites
        html = html.replace(/<link[^>]*rel=["']manifest["'][^>]*>/gi, '');

        // Icons: Hard-replace existing links to ensure correctness
        html = html.replace(/<link[^>]*rel=["']icon["'][^>]*>/gi, '');
        html = html.replace(/<link[^>]*rel=["']apple-touch-icon["'][^>]*>/gi, '');

        // Build manifest URL: must be same-origin as the document so that
        // start_url, scope, and shortcut URLs resolve correctly for PWA install.
        // Pass slug as a query param for reliable org resolution in the handler.
        let manifestHref = '/api/manifest';
        if (ctx.type === 'TENANT' && ctx.slug) {
            manifestHref = `/api/manifest?slug=${encodeURIComponent(ctx.slug)}`;
        }

        // Inject new links — the favicon/apple-touch-icon use linkIconUrl,
        // which honors the OG faviconUrl override; with none, the MyRSI set.
        const iconLinks = linkIconUrl === null
            ? HOUSE_HEAD_ICON_LINKS
            : [`<link rel="icon" href="${escapeHtml(linkIconUrl)}">`, `<link rel="apple-touch-icon" href="${escapeHtml(linkIconUrl)}">`].join('\n');
        const headLinks = `<link rel="manifest" href="${manifestHref}">\n${iconLinks}`;
        html = html.replace('</head>', () => `${headLinks}\n</head>`);

        // Expose the current build id so the client can detect a redeploy and
        // surface a graceful "reload to update" prompt (DeployUpdateBanner) instead
        // of first hitting a stale lazy-chunk 404 → red ErrorBoundary. Opaque +
        // non-sensitive.
        const buildIdJson = JSON.stringify(DEPLOY_ID);
        html = html.replace('</head>', () => `<script${nonced}>window.__BUILD_ID__=${buildIdJson}</script>\n</head>`);

        // The code this host is about to run, named for the browser to fetch while the entry is still on its way
        // (lib/bootPreload.ts): same-origin chunks under `script-src 'self'`, so the links carry no nonce. A suspended org's
        // document and a close's are as they were.
        const face: PreloadFace | null = closed ? null
            : ctx.type === 'TENANT' ? (ctx.suspended ? null : carriesSession ? 'home' : 'door')
            : ctx.type === 'PORTAL' ? 'portal'
            : null;
        const preloads = face ? getPreloadLinks(face) : '';
        if (preloads) html = html.replace('</head>', () => `${preloads}\n</head>`);

        // A tenant's document is the console from its first byte: the body is the one surface root TenantSurface marks again later
        // (the same attributes, so nothing moves), on the org's own ground (`data-ground="light"` for a light org, which the light
        // block in styles/surfaces.css and the __org_theme__ rule below match there), the browser drawing its own parts on that
        // ground, and the member's own Reduce motion on <html> before the stylesheets (lib/bootSplashMarkup.ts MOTION_HEAD_SCRIPT).
        // A member's document (it carries the session cookie, a hint that grants nothing) opens <body> with their own ground
        // (GROUND_BODY_SCRIPT, lib/ground.ts), before the boot's node is parsed: no frame of the other ground. A visitor's document
        // (the door) stays the org's, and so does a suspended org's (its door is all it draws). The org's own ground is marked
        // beside it (`data-org-ground`, lib/themeGround.ts ORG_GROUND_ATTR): what a member's Org default comes to while the boot's
        // theme has not arrived. An installed iOS app draws its clock over the page (black-translucent, white words): on a light
        // org's document the clock takes the default bar, dark words on its own light strip, never white on the light chrome. Held
        // (DASHBOARD_LIGHT_LIVE false), none of the light half is written: the body, the bar and the clock are the dark console's,
        // as before this work.
        if (ctx.type === 'TENANT') {
            const groundScript = DASHBOARD_LIGHT_LIVE && carriesSession && !ctx.suspended ? `\n<script${nonced}>${GROUND_BODY_SCRIPT}</script>` : '';
            const lightAttrs = orgGround === 'light' ? ` data-ground="light" ${ORG_GROUND_ATTR}="light"` : '';
            html = html.replace(/<body\b([^>]*)>/i, (_tag, attrs: string) =>
                `<body${attrs}${/\bdata-surface=/.test(attrs) ? '' : ' data-surface="console"'}${/\bdata-tenant-surface\b/.test(attrs) ? '' : ' data-tenant-surface'}${/\bdata-ground=/.test(attrs) ? '' : lightAttrs}>${groundScript}`);
            html = replaceTag(html, 'meta', 'name', 'color-scheme', orgGround);
            if (orgGround === 'light') html = replaceTag(html, 'meta', 'name', 'apple-mobile-web-app-status-bar-style', 'default');
            html = html.replace(/<head>/i, (head) => `${head}\n<script${nonced}>${MOTION_HEAD_SCRIPT}</script>`);
        }

        // The tenant's boot read, started by the document itself (lib/bootRead.ts): first in the head, before the stylesheets
        // an inline script would wait for. The same two documents are left as they were.
        if (ctx.type === 'TENANT' && !ctx.suspended && !closed) {
            html = html.replace(/<head>/i, (head) => `${head}\n<script${nonced}>${BOOT_READ_SCRIPT}</script>`);
        }

        // Per-org accent theme, THREE rules in one block (lib/orgTheme.ts orgThemeCss): an
        // UNLAYERED :root override of the sky ramp (beats the @layer theme defaults regardless
        // of source order — read by the views not yet on the token layer); a
        // [data-surface='console'] override of the thirteen --sf-brand*/--sf-accent* tokens
        // fitted for the DARK ground (the body root); and the same set fitted for the LIGHT
        // ground under [data-surface='console'][data-ground='light'] (the body root on the
        // light ground) / a descendant [data-ground='light'] root. Each wins over surfaces.css
        // by source order at equal specificity, and all three re-tint the app before React
        // loads (no flash). The bodies are computed OKLCH NUMBERS plus the two fixed ink
        // literals from a RE-VALIDATED accent hex — no attacker-controlled string reaches this
        // CSS context.
        const themeCss = orgAccent ? orgThemeCss(orgAccent) : null;
        if (themeCss) {
            html = html.replace('</head>', () => `<style id="__org_theme__">${themeCss}</style>\n</head>`);
        }

        // 4b. For tenant subdomains, inject a pre-rendered boot splash so the
        // browser paints a branded loading screen instantly — before any React
        // chunks download. Also inject window.__BRANDING__ so the React
        // BootSplash can render identical markup when it takes over.
        if (ctx.type === 'TENANT') {
            // The boot splash and window.__BRANDING__ should always show the
            // org's proper Logo URL — never the small favicon override.
            const brandingJson = JSON.stringify({ name: siteName, iconUrl: splashIconUrl });
            const safeBrandingJson = brandingJson
                .replace(/</g, '\\u003c')
                .replace(/>/g, '\\u003e')
                .replace(/&/g, '\\u0026');

            // The front door's payload: the SAME projection `/api/public?resource=page` serves and
            // the admin previews — through the ONE org-keyed cached loader `getPublicPageCached`
            // (`updatePublicPageConfig` invalidates it on every save, so unpublishing stays immediate
            // and the answering word is at most a TTL old). Never a second hand-built copy of the
            // settings blob. Injected in BOTH modes: with the page off the loader returns the OFF
            // projection, so the door paints on first render. A null (the org unresolvable) injects
            // nothing and the client falls back to the boot branding; so does a document that carries
            // the session cookie (publicPageRead above). featuredTestimonialIds never ride it — the
            // client receives only the resolved anonymized testimonials via /api/public.
            //
            // A SUSPENDED org is never asked for its page — the projection refuses it, and a
            // fetch from the client could only 404 — so the SSR injects the boot-branding OFF
            // projection itself: the four keys, nothing computed, `notices: []`. The ORG OFFLINE
            // refusal then paints at once instead of after a round trip that can only fail.
            let publicPageScript = '';
            if (ctx.slug) {
                let publicPayload: object | null = null;
                if (ctx.suspended) {
                    const suspendedOff: PublicPageOffProjection = {
                        enabled: false,
                        org: { name: siteName, iconUrl: splashIconUrl },
                        motto: '',
                        notices: [],
                    };
                    publicPayload = suspendedOff;
                } else {
                    publicPayload = await publicPageRead;
                }
                if (publicPayload) {
                    const publicJson = JSON.stringify(publicPayload)
                        .replace(/</g, '\\u003c')
                        .replace(/>/g, '\\u003e')
                        .replace(/&/g, '\\u0026');
                    publicPageScript = `;window.__PUBLIC_PAGE__=${publicJson}`;
                }
            }

            // The cold boot's one node (lib/bootSplashMarkup.ts), the same markup React adopts instead of drawing its own. The body
            // is the console root (below), so the org's accent (the __org_theme__ rule above) paints here from the first frame;
            // each token's fallback is the console's own, the accent's the organisation's (re-validated, #rrggbb) where it has one.
            const splashHtml = bootSplashMarkup({
                name: splashName,
                iconUrl: splashIconUrl,
                version: APP_VERSION_LABEL,
                build: DEPLOY_ID,
                signingIn: typeof req.query?.code === 'string',
                // Its fallbacks on the org's ground (the body's tokens win: a member's own ground over it is drawn right).
                accent: orgAccent ?? (orgGround === 'light' ? undefined : V16_ACCENT),
                ground: orgGround,
                adopt: true,
            });
            const splashScripts = `<script${nonced}>${BOOT_SPLASH_SCRIPT};window.__BRANDING__=${safeBrandingJson}${publicPageScript}</script>`;
            html = html.replace('<div id="root"></div>', () => `<div id="root"></div>\n${splashHtml}\n${splashScripts}`);
        }


        // 5. Send Response
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        neverStored(res);
        return res.send(html);

    } catch (error) {
        if (closed) {
            // The plain document, here and not by the redirect below: the address is what the page reads. On the apex /index.html
            // draws Not Found instead of the wall, and a deep link has to survive Open up.
            log.warn('a read did not answer in the close: the plain document', { err: error });
            neverStored(res);
            return res.sendFile(path.join(distPath, 'index.html'));
        }
        log.error('ssr injection failed', { err: error });
        return res.redirect(302, '/index.html');
    }
}
