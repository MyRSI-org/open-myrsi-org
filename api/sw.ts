
import { Request, Response } from 'express';
import { resolveContext } from '../lib/context.js';
import { DEPLOY_ID } from '../lib/deployId.js';
import { DASHBOARD_LIGHT_LIVE, GROUND_PREF_CACHE, GROUND_PREF_PATH, orgGroundOf, themeChromeOf, themeGroundOf, type ConsoleGround } from '../lib/themeGround.js';
import { bootSplashMarkup } from '../lib/bootSplashMarkup.js';
import { APP_VERSION_LABEL } from '../lib/version.js';
import { EAM_ACTIONS, EAM_ID_RE, EAM_PUSH_ACK_ACTION, EAM_SW_MESSAGE } from '../lib/eam.js';
import { readDocumentSettings } from '../lib/db/publicCaches.js';

// DEPLOY_ID (shared with api/index.ts's window.__BUILD_ID__ and GET /api/version)
// is imported from lib/deployId — one process-lifetime id, regenerated each deploy.

/**
 * The page an installed app shows for a navigation with no network: the cold boot's error state, on the ground, nothing to run.
 * The ground is the member's own where this browser holds one (the worker reads lib/ground.ts's Cache Storage copy), else the
 * org's; the page has no stylesheet, so the node carries that ground's own values (lib/bootSplashMarkup.ts).
 */
export function offlinePage(ground: ConsoleGround = 'dark'): string {
    return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
        + `<meta name="color-scheme" content="${ground}"><meta name="theme-color" content="${themeChromeOf(ground)}"><title>Offline</title>`
        + `<style>html,body{margin:0;background:${themeGroundOf(ground)}}</style></head><body>`
        + bootSplashMarkup({ version: APP_VERSION_LABEL, build: DEPLOY_ID, state: 'error', offline: true, surfaceRoot: true, ground })
        + '</body></html>';
}

export default async function handler(req: Request, res: Response) {
    // Resolve org context from hostname to scope branding per-tenant
    let orgId: string | undefined;
    try {
        const ctx = await resolveContext(req);
        // The org lookup failed: could not tell, never the platform's branding served (and cached) as this org's worker.
        if (ctx.type === 'UNKNOWN' && ctx.unreadable) {
            res.setHeader('Cache-Control', 'no-store');
            res.setHeader('Retry-After', '5');
            res.status(503).send('');
            return;
        }
        orgId = ctx.organizationId;
    } catch { /* fall through to defaults */ }

    // Org-scoped branding for dynamic SW generation: the document's own settings (lib/db/publicCaches.ts), held 30 s per org and
    // dropped by every writer of the three keys, so the worker a page load asks for right after its document reads nothing again.
    // A platform host's (no org) are read each time, as the document's are.
    const settings = await readDocumentSettings(orgId);
    const branding = settings.brandingConfig || {};
    const meta = settings.openGraphConfig || {};

    const appName = branding.name || 'Operations Terminal';
    const iconUrl = meta.pwaIconUrl || branding.iconUrl || '/icon.svg';

    // SECURITY: admin-controlled branding values are interpolated into the
    // generated service-worker SOURCE. A single-quote-only escape is not enough —
    // a backslash, backtick, ${...}, newline, or </script> in a branding value
    // breaks out of the string literal and injects arbitrary code into a worker
    // served at Service-Worker-Allowed:/ to every member (persistent, can steal
    // JWTs). JSON.stringify emits a valid, fully-escaped JS string literal at each
    // interpolation point — the exact context-correct pattern api/index.ts already
    // uses for these same values. Do NOT revert to manual .replace() escaping.
    const jsAppName = JSON.stringify(appName);
    const jsIconUrl = JSON.stringify(iconUrl);
    // The emergency message's words for the page (lib/eam.ts), emitted the same way: as JSON
    // string literals, never spliced into code.
    const jsEamMessage = JSON.stringify(EAM_SW_MESSAGE);
    const jsEamIdSource = JSON.stringify(EAM_ID_RE.source);
    const jsEamIdFlags = JSON.stringify(EAM_ID_RE.flags);
    const jsEamAckAction = JSON.stringify(EAM_PUSH_ACK_ACTION);
    const jsEamAckRpc = JSON.stringify(EAM_ACTIONS.ack);
    // A navigation with no network answers the boot's error look in static markup (lib/bootSplashMarkup.ts, offline: its own words,
    // Try again a link that loads the address again). No script, so no nonce is needed; emitted as JSON literals, one per ground:
    // the member's own (the app keeps it in Cache Storage, lib/ground.ts), else the org's. Held (lib/themeGround.ts
    // DASHBOARD_LIGHT_LIVE false), the dark page alone: no org's ground and no member's choice is read.
    const jsOfflinePages = JSON.stringify({ dark: offlinePage('dark'), light: offlinePage('light') });
    const jsOrgGround = JSON.stringify(DASHBOARD_LIGHT_LIVE ? orgGroundOf(settings.themeConfig) : 'dark');
    const jsGroundLive = JSON.stringify(DASHBOARD_LIGHT_LIVE);

    const swCode = `
const CACHE_NAME = 'myrsi-v20-${DEPLOY_ID}';
// The built font files (the self-hosted icon font and the house faces): content-hashed, so a name never changes meaning and the
// cache outlives a deploy. An installed app that goes offline keeps its icons and its type.
const FONT_CACHE = 'myrsi-fonts-v1';
const FONT_FILE = /^\\/assets\\/[^/]+\\.(?:woff2|woff|ttf)$/;
const APP_ICON = ${jsIconUrl};
const OFFLINE_PAGES = ${jsOfflinePages};
const ORG_GROUND = ${jsOrgGround};
// The member's own ground on this browser (lib/themeGround.ts GROUND_PREF_CACHE, GROUND_PREF_PATH; lib/ground.ts writes it): kept across deploys, like the fonts.
const PREFS_CACHE = ${JSON.stringify(GROUND_PREF_CACHE)};
const GROUND_PREF = ${JSON.stringify(GROUND_PREF_PATH)};
const GROUND_LIVE = ${jsGroundLive};
function offlineGround() {
  if (!GROUND_LIVE) return Promise.resolve(ORG_GROUND);
  return caches.open(PREFS_CACHE)
    .then(cache => cache.match(GROUND_PREF))
    .then(hit => (hit ? hit.text() : ''))
    .then(g => (g === 'dark' || g === 'light' ? g : ORG_GROUND), () => ORG_GROUND);
}

// Only pre-cache same-origin assets - external icon URLs are fetched normally by the browser.
// NEVER pre-cache index.html; it must always come from the network so deployments
// with new JS chunk hashes don't get stuck serving stale HTML.
const urlsToCache = [
  APP_ICON
].filter(url => url.startsWith('/'));

self.addEventListener('install', event => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => {
      return Promise.allSettled(
        urlsToCache.map(url => {
          return cache.add(url).catch(err => console.warn('SW: Failed to cache ' + url, err));
        })
      );
    })
  );
});

self.addEventListener('activate', event => {
    event.waitUntil(
        caches.keys().then(cacheNames => {
            return Promise.all(
                cacheNames.map(cacheName => {
                    if (cacheName !== CACHE_NAME && cacheName !== FONT_CACHE && cacheName !== PREFS_CACHE) {
                        return caches.delete(cacheName);
                    }
                })
            );
        })
    );
    return self.clients.claim();
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);

  // Don't intercept API calls or cross-origin requests
  if (url.pathname.startsWith('/api/') || !url.origin.includes(self.location.hostname)) return;

  // A page load (navigation) is the browser's own while it is online: never re-fetched here and never cached. A fetch() from
  // the worker is a subresource request, which content blockers filter and a top-level document is exempt from (a generic
  // rule on '?view=ad' turned every Admin console address into the offline page), and after a deploy the HTML names new
  // chunk files, so cached HTML would strand the app. Only when the browser knows it is offline does the worker answer, with
  // the boot's error look, without trying the network. Chrome 108 (Android) and 112 (desktop) on need no fetch handler to
  // install; this one stays registered for the offline answer, the fonts and the icons.
  if (event.request.mode === 'navigate') {
    if (self.navigator && self.navigator.onLine === false) {
      event.respondWith(offlineGround().then(g => new Response(OFFLINE_PAGES[g], { status: 200, headers: { 'Content-Type': 'text/html' } })));
    }
    return;
  }

  // DO NOT cache JS/CSS chunks in the service worker.
  // Vite chunks have content hashes in their filenames (e.g. index-fvEa46RL.js),
  // so the browser HTTP cache handles them correctly via Cache-Control headers.
  // SW-level caching of chunks creates stale version problems: after a deployment
  // the old SW serves outdated chunks as fallback on network errors (e.g. 522),
  // causing version mismatches that get the app stuck in suspense.
  // Only cache static assets like icons/fonts that don't change between deploys.
  // Fonts are the exception: hashed and immutable, so cache first, the network only for one not yet held.
  if (event.request.method === 'GET' && FONT_FILE.test(url.pathname)) {
    event.respondWith(
      caches.open(FONT_CACHE).then(cache => cache.match(event.request).then(hit => hit || fetch(event.request).then(response => {
        if (response && response.status === 200 && response.type === 'basic') cache.put(event.request, response.clone());
        return response;
      })))
    );
    return;
  }
  if (url.pathname.startsWith('/assets/')) return;

  // For other same-origin requests (icons, fonts, etc.) - network first, cache fallback
  event.respondWith(
    fetch(event.request)
      .then(response => {
        if (event.request.method === 'GET' && response && response.status === 200 && response.type === 'basic') {
          const responseToCache = response.clone();
          caches.open(CACHE_NAME).then(cache => {
            cache.put(event.request, responseToCache);
          });
        }
        return response;
      })
      .catch(async () => {
        // Network failed. Try cache, but if there's no cached entry,
        // return Response.error() - passing undefined to respondWith
        // throws "Failed to convert value to 'Response'" (uncaught
        // promise) and surfaces as a console error on every blocked
        // request (ad-blocker, offline first-load, etc.).
        // Response.error() is the SW equivalent of a NetworkError, so
        // the page sees the same outcome as if we hadn't intercepted.
        const cached = await caches.match(event.request);
        return cached || Response.error();
      })
  );
});

// --- PUSH NOTIFICATION HANDLERS ---

// The emergency message is known by its DATA, never its tag: every thread has a tag of its
// own (eam-<id>), so a second message never replaces the first on the device, and a stand-down
// replaces its own.
const EAM_SW_MESSAGE = ${jsEamMessage};
const EAM_ID_RE = new RegExp(${jsEamIdSource}, ${jsEamIdFlags});
const EAM_ACK_ACTION = ${jsEamAckAction};
const EAM_ACK_RPC = ${jsEamAckRpc};

function eamIdOf(payloadData) {
    if (!payloadData || payloadData.type !== 'eam') return null;
    const id = payloadData.eamId;
    return typeof id === 'string' && EAM_ID_RE.test(id) ? id : null;
}

// The revision the push rang at, which its Acknowledge acknowledges.
function eamRevOf(payloadData) {
    const rev = payloadData ? payloadData.rev : null;
    return typeof rev === 'number' && Number.isSafeInteger(rev) && rev >= 1 ? rev : null;
}

// Acknowledge on the notification: the member's own row, through the same dispatcher and gates as the app, same-origin
// with the session cookie. Every window re-reads; anything short of a 2xx opens the app on the message instead.
function ackFromNotification(eamId, rev, urlToOpen) {
    return fetch('/api/services', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: EAM_ACK_RPC, payload: { eamId: eamId, rev: rev } })
    }).then(function(res) {
        if (!res || !res.ok) throw new Error('not acknowledged');
        return tellWindows(eamId).catch(function() {});
    }).catch(function() {
        return clients.openWindow ? clients.openWindow(urlToOpen) : undefined;
    });
}

// A hint, never content: each window re-reads the message through its own gated read.
function tellWindows(eamId) {
    return clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function(windowClients) {
        windowClients.forEach(function(client) {
            try { client.postMessage({ type: EAM_SW_MESSAGE, eamId: eamId }); } catch (err) { /* a closing window */ }
        });
    });
}

self.addEventListener('push', function(event) {
    if (!event.data) return;

    let data;
    try {
        data = event.data.json();
    } catch (err) {
        data = {
            title: ${jsAppName},
            body: event.data.text()
        };
    }

    if (!data) return;

    const payloadData = (data.data && typeof data.data === 'object') ? data.data : { url: '/' };
    const isHighPriority = payloadData.type === 'eam' || data.tag === 'high-priority';

    const options = {
        body: data.body || 'Operational Alert',
        icon: data.icon || APP_ICON,
        badge: APP_ICON,
        vibrate: isHighPriority ? [300, 100, 300, 100, 300] : [100, 50, 100],
        data: payloadData,
        tag: data.tag || 'general-alert',
        renotify: data.renotify || isHighPriority,
        requireInteraction: data.requireInteraction || isHighPriority,
        actions: data.actions || []
    };

    const shown = self.registration.showNotification(data.title || ${jsAppName}, options);
    // Every open window of this origin hears of an emergency message as it arrives, so a tab
    // whose socket has gone quiet still takes over.
    const eamId = eamIdOf(payloadData);
    event.waitUntil(eamId ? Promise.all([shown, tellWindows(eamId).catch(function() {})]) : shown);
});

self.addEventListener('notificationclick', function(event) {
    event.notification.close();
    const notificationData = event.notification.data || {};
    const urlToOpen = new URL(notificationData.url || '/', self.location.origin).href;
    const eamId = eamIdOf(notificationData);
    const ackRev = eamId && event.action === EAM_ACK_ACTION ? eamRevOf(notificationData) : null;
    if (eamId && ackRev !== null) {
        event.waitUntil(ackFromNotification(eamId, ackRev, urlToOpen));
        return;
    }

    event.waitUntil(
        clients.matchAll({ type: 'window', includeUncontrolled: true }).then(windowClients => {
            if (eamId) {
                // The open app shows an emergency message: focus a window of this origin on
                // whatever page it is and tell it, rather than open a second one.
                const target = windowClients.find(c => c.focused && 'focus' in c)
                    || windowClients.find(c => c.visibilityState === 'visible' && 'focus' in c)
                    || windowClients.find(c => 'focus' in c);
                if (target) {
                    return target.focus().then(function(focused) {
                        (focused || target).postMessage({ type: EAM_SW_MESSAGE, eamId: eamId });
                    }, function() {
                        return clients.openWindow ? clients.openWindow(urlToOpen) : undefined;
                    });
                }
            } else {
                for (let i = 0; i < windowClients.length; i++) {
                    const client = windowClients[i];
                    if (client.url === urlToOpen && 'focus' in client) {
                        return client.focus();
                    }
                }
            }
            if (clients.openWindow) {
                return clients.openWindow(urlToOpen);
            }
        })
    );
});
`;

    res.setHeader('Content-Type', 'application/javascript');
    res.setHeader('Service-Worker-Allowed', '/');
    // CRITICAL: Prevent Cloudflare/browser from caching the SW script.
    // The SW contains a DEPLOY_ID that must change on every deployment so old
    // caches get purged. If Cloudflare caches this response, users get stuck
    // with a stale SW that serves old JS chunks → suspense hang after deploys.
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.status(200).send(swCode);
}
