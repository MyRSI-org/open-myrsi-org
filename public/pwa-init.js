// PWA install prompt capture, Service Worker registration, and stale-chunk recovery.
// Extracted from index.html so CSP can drop `script-src 'unsafe-inline'` in a later change.

(function () {
  // Strip the one-shot cache-bust marker that the stale-chunk recovery paths
  // append (?_r=...) so it never lingers in the address bar, links, or
  // referrers. Runs synchronously at script start — before any React effect
  // reads the URL — and only touches '_r', so it never clobbers OAuth
  // ?code=/state= params (those are consumed later in a useEffect).
  try {
    var _cleanUrl = new URL(window.location.href);
    var _dirty = false;
    if (_cleanUrl.searchParams.has('_r')) {
      _cleanUrl.searchParams.delete('_r');
      _dirty = true;
    }
    // Cloudflare challenge tokens (__cf_chl_f_tk, __cf_chl_rt_tk, __cf_chl_tk, …)
    // can linger in the address bar after a managed/JS challenge solves during a
    // post-deploy reload. Strip any cf-challenge param so the URL stays clean.
    var _cfKeys = [];
    _cleanUrl.searchParams.forEach(function (_v, _k) {
      if (_k.indexOf('__cf_chl') === 0 || _k.indexOf('cf_chl') === 0) _cfKeys.push(_k);
    });
    for (var _i = 0; _i < _cfKeys.length; _i++) { _cleanUrl.searchParams.delete(_cfKeys[_i]); _dirty = true; }
    if (_dirty) {
      window.history.replaceState({}, document.title, _cleanUrl.pathname + _cleanUrl.search + _cleanUrl.hash);
    }
  } catch (e) { /* non-fatal */ }

  // Capture PWA install prompt before it's dismissed by the browser
  window.__pwaInstallPrompt = null;
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    window.__pwaInstallPrompt = e;
    window.dispatchEvent(new Event('pwa-install-available'));
  });
  window.addEventListener('appinstalled', function () {
    window.__pwaInstallPrompt = null;
    window.dispatchEvent(new Event('pwa-installed'));
  });

  // Register Service Worker for PWA and Push Notifications
  if ('serviceWorker' in navigator) {
    // Whether a worker already controlled this page at load. A returning user
    // pinned to a STALE worker from an old deploy (pre-v19 workers precached the
    // app shell, so they serve outdated HTML/chunks) has a controller here; a
    // first-time visitor does not.
    var hadController = !!navigator.serviceWorker.controller;
    var reloadingForSW = false;

    // When a NEW worker takes control (the current network-only worker installs
    // via skipWaiting() then claims via clients.claim()), reload ONCE so the page
    // is controlled by the fresh worker and serves current assets. This is the
    // deterministic takeover path — it replaces the old updatefound→reload, which
    // could double-fire or be missed. Skip on first-ever install (no prior
    // controller → page is already fresh) and while a chunk recovery is mid-flight.
    // Skip too when this page IS the server's build: every deploy and restart installs
    // a new worker, and the document that fetched it was already the new one, so the
    // reload only drew the same page twice (and took unsaved words in another tab with
    // it). A page with no build id was served by a stale worker: it reloads.
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!hadController) return;
      var bootId = (typeof window.__BUILD_ID__ === 'string') ? window.__BUILD_ID__ : null;
      if (!bootId) { reloadForWorker(); return; }
      fetch('/api/version', { cache: 'no-store' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (data) {
          var serverId = data && typeof data.buildId === 'string' ? data.buildId : null;
          if (serverId && serverId !== bootId) reloadForWorker();
        })
        .catch(function () { /* could not tell: DeployUpdateBanner asks again by itself */ });
    });

    function reloadForWorker() {
      if (reloadingForSW || window.__chunkErrorRecovery) return;
      reloadingForSW = true;
      // clients.claim() takes control of EVERY open tab, so reloading them all at
      // once would fan out N concurrent reloads on a deploy. Reload the visible
      // tab immediately; defer background tabs until they're next focused.
      if (document.visibilityState === 'visible') {
        window.location.reload();
      } else {
        document.addEventListener('visibilitychange', function onVis() {
          if (document.visibilityState === 'visible') {
            document.removeEventListener('visibilitychange', onVis);
            window.location.reload();
          }
        });
      }
    }

    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/sw.js', { scope: '/' })
        .then(function (registration) {
          console.log('ServiceWorker registration successful');
          // Force an immediate update check on every load. Returning users may be
          // pinned to a stale worker from an old deploy whose /sw.js lacked a
          // no-store header (so the CDN cached it). update() re-fetches /sw.js
          // (now no-store) so the current worker is discovered and installed
          // promptly instead of waiting for the browser's periodic ~24h check;
          // the controllerchange handler above then performs the single reload.
          registration.update().catch(function () { /* offline / transient */ });
        })
        .catch(function (err) {
          console.log('ServiceWorker registration failed: ', err);
        });
    });
  }

  // The app's code could not be loaded after two cleared-cache reloads: the cold boot's error look (lib/bootSplashMarkup.ts),
  // drawn by hand here because this file imports nothing. Try again is the one cache-busted load the boot's own Try again makes.
  function showLoadFailure() {
    var root = document.getElementById('root');
    if (!root) return;
    // The boot's node sits above every page: the failure must be seen, not hidden under it.
    var boot = document.getElementById('__boot_splash__');
    if (boot && boot.parentNode) boot.parentNode.removeChild(boot);
    var S = '#__load_failed__';
    var css = S + '{position:fixed;inset:0;z-index:9999;box-sizing:border-box;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100dvh;padding:env(safe-area-inset-top) 16px env(safe-area-inset-bottom);background:radial-gradient(ellipse at 50% 0%,var(--sf-accent-soft,rgb(41 168 224 / 0.12)),transparent 60%),var(--sf-ground,#060a12);color:var(--sf-ink,#e8eef9);font-family:var(--font-sans,\'Space Grotesk\',ui-sans-serif,system-ui,sans-serif);text-align:center;-webkit-font-smoothing:antialiased}'
      + S + ' p{margin:0}'
      + S + ' .lf-plate{box-sizing:border-box;width:56px;height:56px;border-radius:14px;display:flex;align-items:center;justify-content:center;background:linear-gradient(150deg,var(--sf-brand-2,#31b6ee),var(--sf-brand-deep,#1180c2));color:var(--sf-on-brand,#04121c)}'
      + S + ' .lf-body{margin-top:20px;display:flex;flex-direction:column;align-items:center;gap:10px;max-width:min(420px,100%)}'
      + S + ' .lf-title{font-weight:600;font-size:34px;line-height:1.15}'
      + S + ' .lf-text{font-size:14px;line-height:1.5;color:var(--sf-mute,#93a3bd)}'
      + S + ' button{box-sizing:border-box;min-height:44px;padding:0 20px;margin-top:6px;border:0;border-radius:8px;background:var(--sf-accent,#4cc3f5);color:var(--sf-on-accent,#04121c);font:inherit;font-weight:600;font-size:14px;cursor:pointer}'
      + S + ' button:focus-visible{outline:2px solid var(--sf-accent,#4cc3f5);outline-offset:3px}';
    root.innerHTML =
      '<div id="__load_failed__" data-surface="console"' +
      // Its own console root, on the ground the body wears (a member's light page fails onto a light page).
      (document.body && document.body.getAttribute('data-ground') === 'light' ? ' data-ground="light"' : '') +
      ' role="alert"><style>' + css + '</style>' +
      '<div class="lf-plate" aria-hidden="true"><svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" focusable="false"><path d="M12 2 4 5v6.1c0 5 3.4 9.5 8 10.9 4.6-1.4 8-5.9 8-10.9V5l-8-3Z"/></svg></div>' +
      '<div class="lf-body"><p class="lf-title">This page could not load.</p>' +
      '<p class="lf-text">Nothing was changed. Try again to load the latest version.</p>' +
      '<button type="button" data-load-retry="">Try again</button></div></div>';
    var btn = root.querySelector('[data-load-retry]');
    if (!btn) return;
    btn.addEventListener('click', function () {
      try {
        var u = new URL(window.location.href);
        u.searchParams.set('_r', Date.now().toString(36));
        window.location.replace(u.toString());
      } catch (e) {
        window.location.reload();
      }
    });
    try { btn.focus(); } catch (e) { /* non-fatal */ }
  }

  // Catch chunk/module load failures from stale caches and auto-recover.
  // sessionStorage-backed retry counter prevents infinite reloads when the
  // failure is upstream (e.g. Cloudflare 522 cached for this hostname).
  function recoverFromStaleChunks(reason) {
    if (window.__chunkErrorRecovery) return;
    window.__chunkErrorRecovery = true;
    var key = '__chunkRecoveryAttempts';
    var attempts = parseInt(sessionStorage.getItem(key) || '0', 10);
    if (attempts >= 2) {
      console.error('Chunk recovery failed after ' + attempts + ' attempts. Showing error.');
      sessionStorage.removeItem(key);
      showLoadFailure();
      return;
    }
    sessionStorage.setItem(key, String(attempts + 1));
    console.warn('Stale module detected (' + reason + '), clearing caches (attempt ' + (attempts + 1) + '/2)...');
    Promise.all([
      navigator.serviceWorker ? navigator.serviceWorker.getRegistrations().then(function (regs) {
        return Promise.all(regs.map(function (r) { return r.unregister(); }));
      }) : Promise.resolve(),
      typeof caches !== 'undefined' ? caches.keys().then(function (names) {
        return Promise.all(names.map(function (n) { return caches.delete(n); }));
      }) : Promise.resolve()
    ]).finally(function () {
      // Navigate to a one-shot cache-busted URL rather than reloading the same
      // href. A same-URL reload can be served from bfcache or satisfied by a
      // still-controlling stale SW (whose cache key matches '/' exactly) and so
      // re-runs the SAME dead chunk map — this is why a plain reload sometimes
      // needed a second hard refresh. A changed URL misses the SW's exact-match
      // cache and evades bfcache, forcing a fresh document + chunk fetch. The
      // '_r' marker is stripped on the next boot (top of this file).
      try {
        var u = new URL(window.location.href);
        u.searchParams.set('_r', Date.now().toString(36));
        window.location.replace(u.toString());
      } catch (e) {
        window.location.replace(window.location.href);
      }
    });
  }

  // Runtime errors from a chunk that FETCHED successfully but is stale/mismatched
  // (e.g. a half-propagated 'vendor-editor' chunk during a deploy window) surface
  // as ordinary TypeErrors — NOT the "Failed to fetch…" signatures above — so the
  // recovery below never fires and the user is stuck until a manual hard-refresh.
  // (The real-world case: ProseMirror's Schema came up null → "Cannot read
  // properties of null (reading 'cached')" on the tiptap editor pages.)
  //
  // We can tell a deploy-transition staleness apart from a genuine bug in the
  // CURRENT build by comparing the running build id (window.__BUILD_ID__, injected
  // into the loaded HTML) against the server's current id (GET /api/version). Only
  // recover when they DIFFER — if they match, the current build is simply erroring,
  // so we let it surface normally instead of masking it behind a reload loop. The
  // 2-attempt guard inside recoverFromStaleChunks bounds it either way.
  var _buildCheckInFlight = false;
  var _confirmedCurrentBuild = false;
  function maybeRecoverOnStaleBuild(reason) {
    if (window.__chunkErrorRecovery || _buildCheckInFlight || _confirmedCurrentBuild) return;
    var bootId = (typeof window.__BUILD_ID__ === 'string') ? window.__BUILD_ID__ : null;
    if (!bootId) return; // nothing to compare against — don't guess
    _buildCheckInFlight = true;
    fetch('/api/version', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) {
        var serverId = data && typeof data.buildId === 'string' ? data.buildId : null;
        if (!serverId) return;
        if (serverId !== bootId) {
          recoverFromStaleChunks('stale build (' + reason + ')');
        } else {
          // Confirmed on the current build: stop re-probing /api/version on
          // every subsequent error this session — this is a real bug, not staleness.
          _confirmedCurrentBuild = true;
        }
      })
      .catch(function () { /* transient network / CDN error — ignore */ })
      .finally(function () { _buildCheckInFlight = false; });
  }

  window.addEventListener('error', function (e) {
    var msg = e.message || '';
    if (msg && (msg.indexOf('Failed to fetch dynamically imported module') !== -1 ||
      msg.indexOf('ChunkLoadError') !== -1 ||
      msg.indexOf('Loading chunk') !== -1)) {
      recoverFromStaleChunks('error: ' + msg);
      return;
    }
    // Only genuine script runtime errors carry an Error object (e.error); resource
    // load failures (img/script 404) dispatch a plain Event with none — ignore those.
    if (e.error) {
      maybeRecoverOnStaleBuild('error: ' + (msg || (e.error && e.error.message) || 'runtime'));
    }
  }, true);

  window.addEventListener('unhandledrejection', function (e) {
    var msg = e.reason && (e.reason.message || String(e.reason));
    if (msg && (msg.indexOf('Failed to fetch dynamically imported module') !== -1 ||
      msg.indexOf('error loading dynamically imported module') !== -1 ||
      msg.indexOf('Unable to preload CSS') !== -1)) {
      recoverFromStaleChunks('rejection: ' + msg);
      return;
    }
    if (msg) {
      maybeRecoverOnStaleBuild('rejection: ' + msg);
    }
  });
})();
