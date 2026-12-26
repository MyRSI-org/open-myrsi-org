/**
 * The v16 console ground (styles/surfaces.css [data-surface='console']): the browser's theme colour where an organisation sets
 * none, in the served page (api/index.ts), the installed app's manifest (api/query.ts handleManifest) and the offline page
 * (api/sw.ts). DashboardApp and index.html carry the same literal (tests/splashThemeColour.test.ts holds them equal). Import-free.
 */
export const THEME_GROUND = '#060a12';

/**
 * The v16 console chrome (styles/surfaces.css --sf-chrome, the shell's top bar): a tenant's status bar where its organisation
 * sets none (api/index.ts and DashboardApp alike, tests/splashThemeColour.test.ts), so the bar never changes colour as the shell
 * takes over from the boot. Import-free.
 */
export const THEME_CHROME = '#080d18';

/** The console's LIGHT ground (styles/surfaces.css [data-surface='console'][data-ground='light'] --sf-ground). */
export const THEME_GROUND_LIGHT = '#eef1f6';

/** The light chrome's opaque base (the light block's --sf-chrome is white at 0.92): a light tenant's status bar. */
export const THEME_CHROME_LIGHT = '#ffffff';

/** The two console grounds (lib/orgTheme.ts ThemeGround, restated here so the server's boot imports nothing). */
export type ConsoleGround = 'dark' | 'light';

/**
 * The member dashboard's light ground is LIVE: the server writes the org's ground and, on a member's document, the body script;
 * the status bar, manifest and offline page follow the org's ground; TenantSurface wears the member's own choice, else the org's;
 * Settings shows the Theme card and Branding's scope line names the dashboard. Set false, every reader holds the dark console as
 * before this work (the door, the sign-in pages, the setup, a member's arrival and the handle change then wear the org's ground
 * on their own roots, lib/orgTheme.ts groundRootProps); the tests that mock it prove that branch still holds. `boolean`, not the
 * literal, so a reader's branch is not a constant condition.
 */
export const DASHBOARD_LIGHT_LIVE: boolean = true;

/**
 * The org's own ground, written by the server on a tenant's <body> (`data-org-ground="light"`; dark is no attribute) beside the
 * ground the body wears, which a member's own choice may change. TenantSurface reads it while the boot's theme has not arrived
 * (a degraded boot answers the member and no theme), so a member on Org default of a light org stays light.
 */
export const ORG_GROUND_ATTR = 'data-org-ground';

/**
 * An organisation's own ground: its Branding › Colour surface (`settings.themeConfig.surface`), dark unless it is exactly the
 * light literal. What every tenant document, manifest and offline page starts on, and what a member's "Org default" is.
 */
export function orgGroundOf(theme: unknown): ConsoleGround {
    return theme !== null && typeof theme === 'object' && (theme as { surface?: unknown }).surface === 'light' ? 'light' : 'dark';
}

/** The ground's page colour (the manifest's launch splash, the offline page). */
export const themeGroundOf = (ground: ConsoleGround): string => (ground === 'light' ? THEME_GROUND_LIGHT : THEME_GROUND);

/** The ground's chrome (the status bar where the organisation sets no colour of its own). */
export const themeChromeOf = (ground: ConsoleGround): string => (ground === 'light' ? THEME_CHROME_LIGHT : THEME_CHROME);

/**
 * Marks a tenant's `<meta name="theme-color">` as the house default (the organisation set no colour of its own), so the member's
 * ground may change it: the boot's body script (lib/bootSplashMarkup.ts GROUND_BODY_SCRIPT) and lib/ground.ts touch only a
 * marked tag. An organisation's own colour stands on both grounds.
 */
export const HOUSE_CHROME_ATTR = 'data-house-chrome';

/**
 * The worker's copy of the member's own ground (api/sw.ts): an offline page has no script and no localStorage, so the app keeps
 * the choice in Cache Storage too (lib/ground.ts), and the worker answers an offline navigation on it, else on the org's ground.
 */
export const GROUND_PREF_CACHE = 'myrsi-prefs-v1';
export const GROUND_PREF_PATH = '/__myrsi/ground';
