// The product version this build IS — distinct from DEPLOY_ID (lib/deployId.ts), which is
// the per-process build identifier used for cache-busting and the "new build, reload" banner.
//
// Nothing keyed "once per version" before v16: package.json is 0.0.0 and the version string
// was hand-typed in four places ("Termlink v15.6.0"). The v16 uplift shell (release_notices,
// users.release_seen_version), the Help report envelope and the sidebar build row all key on
// this constant instead. Bump it at release; the `-dev` suffix marks a v16 branch build.
//
// Shared by server (api/index.ts SSR splash) and client (Sidebar, BootSplash, DashboardApp).
export const APP_VERSION = '16.0.10';

/** The label users see: "v16.0.0". */
export const APP_VERSION_LABEL = `v${APP_VERSION}`;

/**
 * The release LINE of a version string — `major.minor` ("16.0" for "16.0.0-dev", "16.0.0" and
 * "16.0.1"). Null for anything that is not `major.minor.patch[-suffix]`.
 *
 * A hotfix must not re-show day one, a member who first signs in after a hotfix must still see
 * it, and a clone rehearsal on "16.0.0-dev" must key the same rows as the release. So the uplift
 * shell keys on the line, derived from APP_VERSION — never hand-typed.
 */
export function releaseLineOf(version: string): string | null {
    const m = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}(?:-[0-9A-Za-z.]+)?$/.exec(version);
    return m ? `${Number(m[1])}.${Number(m[2])}` : null;
}

/**
 * The release line THIS build writes and reads: `release_notices.version` and
 * `users.release_seen_version` both hold it. A build whose APP_VERSION does not parse fails at
 * import — a malformed constant must never key a release silently.
 */
export const RELEASE_KEY: string = (() => {
    const line = releaseLineOf(APP_VERSION);
    if (!line) throw new Error(`lib/version.ts: APP_VERSION "${APP_VERSION}" is not major.minor.patch[-suffix]`);
    return line;
})();

/**
 * Build drift: the server answered with a build other than the one this bundle IS. False when
 * the server value is missing — an older server, a payload without the key, the boot seed — or
 * equal. "No drift" is the safe default: a false positive is a reload prompt in every open
 * tab, and a stale tab is only ever one reload away from the truth.
 */
export function isBuildDrift(server: string | null | undefined, client: string): boolean {
    if (typeof server !== 'string' || server === '') return false;
    return server !== client;
}

/**
 * The server's build version as a query payload carries it: `buildVersion` at the top level
 * (the `main` state subset) or under `config` (the `initial-state` boot
 * bundle's client config). Null when the payload does not carry it at all — that payload
 * says nothing about drift, and the reader must not clear what an earlier one established.
 */
export function readServerBuildVersion(payload: unknown): string | null {
    if (!payload || typeof payload !== 'object') return null;
    const top = (payload as { buildVersion?: unknown }).buildVersion;
    if (typeof top === 'string' && top !== '') return top;
    const config = (payload as { config?: unknown }).config;
    if (config && typeof config === 'object') {
        const nested = (config as { buildVersion?: unknown }).buildVersion;
        if (typeof nested === 'string' && nested !== '') return nested;
    }
    return null;
}
