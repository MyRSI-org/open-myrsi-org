import type { BrandingConfig, PublicPageConfig, ThemeConfig } from '../../../../types';
import { normalizeHexColor } from '../../../../lib/color';
import { ACCENT_PRESETS } from '../../../../lib/accentPresets';
import type { ThemeGround } from '../../../../lib/orgTheme';
import { DASHBOARD_LIGHT_LIVE } from '../../../../lib/themeGround';
import { MAX_MOTTO } from '../publicPage/publicPageForm';
import { placeOf } from '../../../../lib/adminConsole/pages';

// =============================================================================
// The identity step's form substrate. Pure helpers, no React: the wizard step, the admin
// console's Identity page (its colour band) and their tests share ONE reading of the blobs
// the org's identity spans.
//
// The step is edited as one card and saved as TWO writes, in order: identity →
// admin:update_branding_identity ONLY the changed name, icon, motto and banner theme →
// admin:update_theme_config { enabled: true, accent, surface } The identity write is a patch (an
// absent key is unchanged), so nothing else moves, and the page's switch stays exactly what the
// server says (finishing setup never publishes anybody).
// =============================================================================

/** brandingConfig.name — the door's band and h1. The server has no cap of its own; the field keeps a headline a headline. */
export const MAX_NAME = 60;
export { MAX_MOTTO };

/**
 * What an org with no theme wears: the console's own cyan, which is also a curated preset —
 * so the picker opens on the truth, with the matching swatch checked, rather than on a colour
 * the org never chose. Looked up by name so a re-ordered preset list cannot move it.
 */
export const DEFAULT_ACCENT: string = (ACCENT_PRESETS.find((p) => p.name === 'Cyan') ?? ACCENT_PRESETS[0]).hex;

export interface IdentityDraft {
    name: string;
    motto: string;
    /** Canonical #rrggbb — every path into the draft runs normalizeHexColor first. */
    accent: string;
    surface: ThemeGround;
    iconUrl: string;
    heroImageUrl: string;
}

export type IdentityField = keyof IdentityDraft;

export const IDENTITY_FIELDS: readonly IdentityField[] = ['name', 'motto', 'accent', 'surface', 'iconUrl', 'heroImageUrl'];

/** The three server blobs the draft reads from and writes over. */
export interface IdentityServer {
    brandingConfig: BrandingConfig;
    publicPageConfig: PublicPageConfig;
    themeConfig: Partial<ThemeConfig> | undefined;
}

/** The ground a saved theme names — `light` only when it says exactly that (never any other caller string). */
export const groundOf = (themeConfig: Partial<ThemeConfig> | undefined): ThemeGround =>
    themeConfig?.surface === 'light' ? 'light' : 'dark';

/** The accent a saved theme names when it is enabled and valid; the console default otherwise. */
export const accentOf = (themeConfig: Partial<ThemeConfig> | undefined): string =>
    (themeConfig?.enabled === true ? normalizeHexColor(themeConfig.accent) : null) ?? DEFAULT_ACCENT;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The server's four blobs as the step edits them. */
export function draftFromServer(server: IdentityServer): IdentityDraft {
    return {
        name: str(server.brandingConfig?.name),
        iconUrl: str(server.brandingConfig?.iconUrl),
        motto: str(server.publicPageConfig?.motto),
        heroImageUrl: str(server.publicPageConfig?.heroImageUrl),
        accent: accentOf(server.themeConfig),
        surface: groundOf(server.themeConfig),
    };
}

/**
 * The draft with the fields the admin has touched kept and everything else taken from the
 * server: what survives a `settings_update` (another admin's save, this step's own first
 * write) landing under a half-typed motto. The `mergeServerConfig` idiom (publicPageForm.ts).
 */
export function mergeServerIdentity(draft: IdentityDraft, server: IdentityDraft, dirty: ReadonlySet<IdentityField>): IdentityDraft {
    const next: IdentityDraft = { ...server };
    for (const field of dirty) (next as Record<IdentityField, unknown>)[field] = draft[field];
    return next;
}

const HTTPS_RE = /^https:\/\//i;
/** The same-origin prefixes brandingConfig.iconUrl may keep (lib/imageUrl.ts LOCAL_PATH_PREFIXES) — the seeded /media/cross-swords.png round-trips. */
const LOCAL_ICON_RE = /^\/(media|assets|icons)\//;

/**
 * The first thing wrong with the draft, in words, or null. Mirrors the server's checks so a
 * refused save is rare — and says the one thing the server would do SILENTLY (an icon URL it
 * refuses is cleared to '' without a word).
 */
export function validateIdentity(draft: IdentityDraft): string | null {
    const name = draft.name.trim();
    if (!name) return 'Give the org a name. It is the first thing on the door.';
    if (name.length > MAX_NAME) return `The name must be ${MAX_NAME} characters or fewer.`;
    if (draft.motto.length > MAX_MOTTO) return `The motto must be ${MAX_MOTTO} characters or fewer.`;
    if (!normalizeHexColor(draft.accent)) return 'Pick an accent. One of the seven, or a six-digit hex.';
    if (draft.iconUrl && !HTTPS_RE.test(draft.iconUrl) && !LOCAL_ICON_RE.test(draft.iconUrl)) return 'The icon must be an https image URL.';
    if (draft.heroImageUrl && !HTTPS_RE.test(draft.heroImageUrl)) return 'The banner must be an https image URL.';
    return null;
}

// -----------------------------------------------------------------------------
// The two writes, in order. Each carries ONLY its own fields.
// -----------------------------------------------------------------------------

export type IdentityWrite = 'identity' | 'theme';
export const IDENTITY_WRITES: readonly IdentityWrite[] = ['identity', 'theme'];

/** The draft fields each write carries — the dirty set clears per write, so a failed second write keeps the first's fields clean. */
export const WRITE_FIELDS: Record<IdentityWrite, readonly IdentityField[]> = {
    identity: ['name', 'iconUrl', 'motto', 'heroImageUrl'],
    theme: ['accent', 'surface'],
};

/** admin:update_branding_identity is a patch: ONLY the identity fields the admin touched (the name trimmed), or null for none. */
export function identityPatchOf(draft: IdentityDraft, dirty: ReadonlySet<IdentityField>): Record<string, string> | null {
    const out: Record<string, string> = {};
    for (const field of WRITE_FIELDS.identity) {
        if (!dirty.has(field)) continue;
        out[field] = field === 'name' ? draft.name.trim() : (draft[field] as string);
    }
    return Object.keys(out).length > 0 ? out : null;
}

/** admin:update_theme_config: saving the step always ENABLES the theme — the org chose a colour. */
export function themePayload(draft: IdentityDraft): { enabled: true; accent: string; surface: ThemeGround } {
    return { enabled: true, accent: draft.accent, surface: draft.surface };
}

/** The risk banner's title when a write fails — it names WHICH of the two did not land; what saved before it is kept. */
export const WRITE_FAILED: Record<IdentityWrite, string> = {
    identity: 'The org name, icon, motto and banner did not save.',
    theme: 'The accent and surface did not save.',
};

/**
 * Where each write's fields are edited later — the console page's REAL place (placeOf, the words
 * the DONE step's rows and the release notices use). All of them are Branding › Identity's, the
 * colour included.
 */
export const WRITE_LATER_IN: Record<IdentityWrite, string> = {
    identity: placeOf('public.name'),
    theme: placeOf('public.name'),
};

const writeFailedBody = (write: IdentityWrite): string =>
    `What saved before it is kept. Fix it and try again, or finish this later in ${WRITE_LATER_IN[write]}.`;

/** The risk banner's body, per write — it names the tab where THAT write's fields live. */
export const WRITE_FAILED_BODY: Record<IdentityWrite, string> = {
    identity: writeFailedBody('identity'),
    theme: writeFailedBody('theme'),
};

// -----------------------------------------------------------------------------
// The words. Flagged where the canvas said otherwise.
// -----------------------------------------------------------------------------

export const IDENTITY_COPY = {
    title: 'Make it look like your org',
    lede: 'Everything here is changeable later from settings. Members see it the moment you finish.',
    name: 'Org name',
    motto: 'Motto',
    mottoOptional: 'Optional',
    accent: 'Accent',
    accentHint: 'Used for buttons, links, the plate and the banner glow.',
    ownColour: 'Or your own',
    surface: 'Surface',
    // The dashboard's half says so only once it is live (lib/themeGround.ts DASHBOARD_LIGHT_LIVE): until then it stays dark.
    surfaceScope: DASHBOARD_LIGHT_LIVE
        ? 'Light applies to your public page, the sign-in pages and the member dashboard, with your accent or the standard one. Each member can choose their own in Settings.'
        : 'Light applies to your public page and the sign-in pages, with your accent or the standard one. The member dashboard stays dark.',
    // An admin whose own Theme is Light or Dark sees no change when the org's surface flips, and was never told why. Said
    // under the surface only while their own choice stands over the org's (lib/ground.ts).
    surfaceOwnChoice: (own: 'dark' | 'light'): string => {
        const word = own === 'light' ? 'Light' : 'Dark';
        return `Your own Theme on this device is ${word}, so you keep seeing ${word} whatever you pick here. To see your org's, set Theme to Org default in Settings.`;
    },
    icon: 'Icon',
    iconDrop: 'Drop an icon',
    banner: 'Banner',
    bannerDrop: 'Drop an image · 1600×420',
    back: 'Back',
    save: 'Save and continue',
    saving: 'Saving…',
    previewEyebrow: 'Live preview',
    previewWhat: 'Front door',
    pageOffWord: 'Public page is off',
    pageOff: 'Visitors get the sign-in card only. Turn it on in settings once you’ve written an About and listed your services. The preview above becomes the full page. Finishing setup never publishes anybody.',
    pageOnWord: 'Public page is on',
    pageOn: 'Visitors get the full page. Exactly what the preview shows, with your changes once you save. Finishing setup changes nothing about that.',
} as const;
