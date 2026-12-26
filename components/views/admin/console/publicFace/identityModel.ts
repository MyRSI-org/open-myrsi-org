/**
 * Branding's form pages. Identity holds the name, the logo and the colour (brandModel.ts, IdentityPage.tsx); this module
 * holds the theme's measure, the members' sounds, the clients' invite and the link preview's fields. Pure: no React.
 */
import type { BrandingConfig, HeroCardConfig, OpenGraphConfig, ThemeConfig } from '../../../../../types';
import { normalizeHexColor } from '../../../../../lib/color';
import { sanitizePublicLinkUrl } from '../../../../../lib/linkUrl';
import { sanitizeImageUrl } from '../../../../../lib/imageUrl';
import { accentRampHexes, brandInk, fitAccentForGround, TEXT_FLOOR, type ThemeGround } from '../../../../../lib/orgTheme';
import { DEFAULT_ACCENT } from '../../appearance/identityForm';
import { SEEDED_EAM_SOUND_URLS, eamToneChoiceOf, type EamToneChoice } from '../../../../../lib/eamTone';

// ── The pages ──────────────────────────────────────────────────────────────────────────────────

/** The Branding tabs with one form and one write of their own: Members (the sounds) and Link preview. */
export type PublicFormPage = 'public.sounds' | 'public.preview';
export const PUBLIC_FORM_PAGES: readonly PublicFormPage[] = ['public.sounds', 'public.preview'];

/**
 * Each page's one write (api/actions/admin.ts). The page opens on the permission that write sits on (the registry,
 * lib/adminConsole/pages.ts; tests/consoleIdentityTheme pins the two equal), so a page whose Save the server would refuse
 * is never drawn (hide, never grey). Members sends ONLY its own changed fields: the server merges them.
 */
export const PAGE_ACTION: Readonly<Record<PublicFormPage, string>> = Object.freeze({
    'public.sounds': 'admin:update_branding_config',
    'public.preview': 'admin:update_opengraph_config',
});

/** The client invite (Branding › Clients, "Discord invite for clients"): its write and the permission that draws it. */
export const CLIENT_INVITE_ACTION = 'admin:update_hero_config';
export const CLIENT_INVITE_PERMISSION = 'admin:config:branding';

/** Each page's one line under its tab: what it governs. */
export const PAGE_EXPLAINER: Readonly<Record<PublicFormPage, string>> = Object.freeze({
    'public.sounds': 'The sounds the app plays, emergency messages included.',
    'public.preview': 'How a link to your page looks when it is shared, and the icons browsers and phones show for it.',
});

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

// ── Sounds ─────────────────────────────────────────────────────────────────────────────────────

export const SOUND_FIELDS = [
    { key: 'bootSoundUrl', label: 'Sign-in sound' },
    { key: 'newRequestSoundUrl', label: 'New request sound' },
    { key: 'assignmentSoundUrl', label: 'Assignment sound' },
    { key: 'radioMicCueUrl', label: 'Radio mic click' },
    { key: 'radioSquelchUrl', label: 'Radio squelch' },
] as const;
export type SoundKey = typeof SOUND_FIELDS[number]['key'];

/**
 * The emergency message's sound, apart from the others: a CHOICE, none by default, the built-in tone, or the org's own file,
 * played once. Stored as `eamTone` beside `eamSoundUrl` (lib/eamTone.ts).
 */
export const EAM_TONE_OPTIONS = [
    { value: 'none', label: 'None' },
    { value: 'builtin', label: 'Built-in tone' },
    { value: 'file', label: 'Your own file' },
] as const;

export interface SoundsDraft {
    bootSoundUrl: string;
    newRequestSoundUrl: string;
    assignmentSoundUrl: string;
    eamSoundUrl: string;
    eamTone: EamToneChoice;
    radioMicCueUrl: string;
    radioSquelchUrl: string;
}

export function soundsOf(b: BrandingConfig | undefined): SoundsDraft {
    const r = (b ?? {}) as unknown as Record<string, unknown>;
    return {
        bootSoundUrl: str(r.bootSoundUrl),
        newRequestSoundUrl: str(r.newRequestSoundUrl),
        assignmentSoundUrl: str(r.assignmentSoundUrl),
        // The default every org was seeded with before v16 is not the org's choice and never plays (lib/eamTone.ts): it is the empty field it stands
        // for. Left untouched, the stored value is kept (only changed fields are written). An org that stored Your own file with that link chose it,
        // and sees the link it saved (keep it; an org can change it).
        eamSoundUrl: r.eamTone !== 'file' && SEEDED_EAM_SOUND_URLS.includes(str(r.eamSoundUrl).trim()) ? '' : str(r.eamSoundUrl),
        // The stored choice, or what an org from before the choice existed reads as (lib/eamTone.ts): never built-in by inference.
        eamTone: eamToneChoiceOf(b),
        radioMicCueUrl: str(r.radioMicCueUrl),
        radioSquelchUrl: str(r.radioSquelchUrl),
    };
}

/** How many of the six sounds play: the five set to a file, and the emergency message's unless it is None. */
export const soundsSet = (d: SoundsDraft): number => SOUND_FIELDS.filter((f) => d[f.key].trim() !== '').length + (d.eamTone === 'none' ? 0 : 1);

const MP3_RE = /\.mp3(\?.*)?$/i;

/** As nameProblems: a changed sound the server would drop is said first; an untouched legacy one is never judged. */
export function soundProblems(d: SoundsDraft, changed: ReadonlySet<keyof SoundsDraft>): Partial<Record<keyof SoundsDraft, string>> {
    const out: Partial<Record<keyof SoundsDraft, string>> = {};
    for (const f of SOUND_FIELDS) {
        const v = d[f.key].trim();
        if (!changed.has(f.key) || v === '') continue;
        if (sanitizePublicLinkUrl(v) === null || !MP3_RE.test(v)) out[f.key] = 'Use an https link to an .mp3 file.';
    }
    // Its own file needs a file: judged when the choice or the link changed, so a legacy value never blocks a save.
    if (d.eamTone === 'file' && (changed.has('eamTone') || changed.has('eamSoundUrl'))) {
        const v = d.eamSoundUrl.trim();
        if (v === '') out.eamSoundUrl = 'Add an https link to an .mp3 file.';
        else if (sanitizePublicLinkUrl(v) === null || !MP3_RE.test(v)) out.eamSoundUrl = 'Use an https link to an .mp3 file.';
    }
    return out;
}

/**
 * admin:update_branding_config MERGES the keys it is sent: ONLY this page's changed fields, never the bundle's blob, so
 * a stale tab can never carry an old name or logo into a save (the server refuses one that differs).
 */
export function brandingPayload<T extends object>(d: T, changed: ReadonlySet<keyof T>): Partial<BrandingConfig> {
    const out: Record<string, unknown> = {};
    for (const k of changed) {
        const v = d[k];
        out[k as string] = typeof v === 'string' ? v.trim() : v;
    }
    return out as Partial<BrandingConfig>;
}

// ── Theme ──────────────────────────────────────────────────────────────────────────────────────

export interface ThemeDraft {
    accent: string;
    surface: ThemeGround;
}

/**
 * The colour the picker opens on: the saved accent whether or not the theme is switched on (an org that switched its
 * colour off keeps it for next time — the write below carries it), the console's default otherwise.
 */
export function themeOf(t: Partial<ThemeConfig> | undefined): ThemeDraft {
    return { accent: normalizeHexColor(t?.accent) ?? DEFAULT_ACCENT, surface: t?.surface === 'light' ? 'light' : 'dark' };
}

/** The switch's two writes: on carries the draft; off keeps the colour so switching back on finds it. */
export function themeSwitchPayload(on: boolean, d: ThemeDraft): { enabled: boolean; accent: string; surface: ThemeGround } {
    return { enabled: on, accent: d.accent, surface: d.surface };
}

/** 1k's GENERATED strip: seven stops of the ramp the app paints from the accent (lib/orgTheme accentRampHexes). */
export const RAMP_STOPS = ['100', '200', '300', '400', '500', '700', '900'] as const;

export function rampSwatches(accent: string): Array<{ stop: string; hex: string }> {
    const ramp = accentRampHexes(accent);
    if (!ramp) return [];
    const out: Array<{ stop: string; hex: string }> = [];
    for (const stop of RAMP_STOPS) {
        const hex = ramp[stop];
        if (typeof hex === 'string') out.push({ stop, hex });
    }
    return out;
}

export interface Measured {
    /** The fitted accent on the chosen ground: text, icons, links. */
    text: { ratio: number; moved: 'none' | 'lightened' | 'darkened' };
    /** The ink on a filled accent shape: a primary button's label. */
    label: { ratio: number };
}

/** "MEASURED ON THE SHADES THAT ACTUALLY PAINT": both pairings as WCAG ratios, null for a hex the picker would not take. */
export function measure(d: ThemeDraft): Measured | null {
    const fit = fitAccentForGround(d.accent, d.surface);
    const ink = brandInk(d.accent);
    if (!fit || !ink) return null;
    return { text: { ratio: fit.ratio, moved: fit.direction }, label: { ratio: ink.ratio } };
}

/** "9.8:1" */
export const ratioWords = (r: number): string => `${r.toFixed(1)}:1`;

/** AA for body text, or why not — said, never refused. */
export function gradeWords(ratio: number): { word: string; ok: boolean } {
    if (ratio >= TEXT_FLOOR) return { word: 'AA', ok: true };
    if (ratio >= 3) return { word: 'large text only', ok: false };
    return { word: 'below AA', ok: false };
}

// ── Discord invite for clients ────────────────────────────────────────

/**
 * What Invite for clients edits: the one value of the old card that still reaches a client — the Discord
 * invite, the "Open Discord" a client is shown when their reputation is too low to file a request. The card's title,
 * line, picture and org link render nowhere since the v16 client home replaced the card, so they are not offered (a
 * field for them would claim a change it never made); their stored values are kept by every save.
 */
export interface HeroDraft {
    discordUrl: string;
}

export function heroOf(h: HeroCardConfig | undefined): HeroDraft {
    return { discordUrl: str(h?.discordUrl) };
}

/** admin:update_hero_config REPLACES the blob: the server's own, the invite on top. */
export function heroPayload(server: HeroCardConfig | undefined, d: HeroDraft): HeroCardConfig {
    const base: HeroCardConfig = { title: '', subtitle: '', backgroundImageUrl: '', organizationUrl: '', ...((server ?? {}) as Partial<HeroCardConfig>), discordUrl: '' };
    return { ...base, discordUrl: d.discordUrl.trim() };
}

export function heroProblems(d: HeroDraft, changed: ReadonlySet<keyof HeroDraft>): Partial<Record<keyof HeroDraft, string>> {
    const v = d.discordUrl.trim();
    return changed.has('discordUrl') && v !== '' && sanitizePublicLinkUrl(v) === null
        ? { discordUrl: 'Use an https invite link; this one would not be kept.' }
        : {};
}

// ── Site metadata ──────────────────────────────────────────────────────────────────────────────

/**
 * What the metadata section edits: the fields the server puts into the page's head and its app manifest (api/index.ts,
 * api/query.ts buildManifest). The keywords and the link-card size the old tab offered are not written into the page
 * (the card size is fixed at the large picture), so they are not offered; their stored values are kept.
 */
export interface MetadataDraft {
    title: string;
    description: string;
    themeColor: string;
    imageUrl: string;
    faviconUrl: string;
    pwaIconUrl: string;
}

export function metadataOf(o: OpenGraphConfig | undefined): MetadataDraft {
    return {
        title: str(o?.title),
        description: str(o?.description),
        themeColor: str(o?.themeColor),
        imageUrl: str(o?.imageUrl),
        faviconUrl: str(o?.faviconUrl),
        pwaIconUrl: str(o?.pwaIconUrl),
    };
}

export function metadataProblems(d: MetadataDraft, changed: ReadonlySet<keyof MetadataDraft>): Partial<Record<keyof MetadataDraft, string>> {
    const out: Partial<Record<keyof MetadataDraft, string>> = {};
    if (changed.has('themeColor') && d.themeColor.trim() !== '' && normalizeHexColor(d.themeColor) === null) out.themeColor = 'Use # and six hex digits.';
    for (const k of ['imageUrl', 'faviconUrl', 'pwaIconUrl'] as const) {
        const v = d[k].trim();
        if (changed.has(k) && v !== '' && sanitizeImageUrl(v) === null) out[k] = 'That image link would not be kept: use an https link to a PNG, JPEG, WEBP, GIF or AVIF.';
    }
    return out;
}

/** admin:update_opengraph_config REPLACES the blob: the server's own, the draft on top, the colour as the server keeps it. */
export function metadataPayload(server: OpenGraphConfig | undefined, d: MetadataDraft): OpenGraphConfig {
    const color = normalizeHexColor(d.themeColor);
    const base = { ...((server ?? {}) as unknown as Record<string, unknown>) };
    delete base.themeColor;
    return {
        ...(base as unknown as OpenGraphConfig),
        title: d.title.trim(),
        description: d.description.trim(),
        imageUrl: d.imageUrl.trim(),
        faviconUrl: d.faviconUrl.trim(),
        pwaIconUrl: d.pwaIconUrl.trim(),
        ...(color ? { themeColor: color } : {}),
    };
}

/** "1 unsaved change" / "3 unsaved changes". */
export const unsavedWords = (n: number): string => `${n} unsaved ${n === 1 ? 'change' : 'changes'}`;
