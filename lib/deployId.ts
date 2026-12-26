// Single process-lifetime build/deploy identifier.
//
// Computed once when this module is first evaluated (server boot) and stable for
// the life of the Node process, so it changes on every (re)deploy — each deploy
// starts a fresh container/process. One shared source of truth for:
//   - api/sw.ts      — service-worker cache name (busts old caches on deploy)
//   - api/index.ts   — injected as window.__BUILD_ID__ so a running client knows
//                      exactly which build it loaded
//   - api/version.ts — GET /api/version; the client polls this and compares it to
//                      window.__BUILD_ID__ to detect a new deploy and surface a
//                      graceful "reload to update" banner BEFORE it hits a stale
//                      lazy-chunk 404 (which otherwise shows the red ErrorBoundary).
//
// Value is base-36 epoch-ms — opaque, non-sensitive, monotonic across deploys.
export const DEPLOY_ID = Date.now().toString(36);
