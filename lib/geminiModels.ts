// The Gemini models an org admin can choose in Admin → AI Settings, and the only model ids the
// server ever sends to Google. Shared by the client dropdown (AIConfigTab, ConfigContext) and the
// server (lib/ai.ts, and the aiConfig write and read paths), so the list, the default and the
// migrations cannot drift apart. Dependency-free, so it compiles under both tsconfigs.
//
// Why a fixed list and not free text: @google/genai puts the model id into the request path
// without encoding it and refuses only "..", "?" and "&". A crafted id such as
// "%2e%2e/batches/x:cancel#" makes the server POST, with the org's API key, to other Gemini API
// endpoints. Only the exact ids below are ever stored or sent.
//
// Sources (checked 2026-12-09): https://aistudio.google.com/docs/models, /docs/deprecations and
// /docs/changelog. Adding a model is a code change: append it here with its exact id.

export interface GeminiModelOption {
    /** The exact model code the API expects. */
    readonly id: string;
    /** Google's name for the model. */
    readonly name: string;
    /** Short guidance shown beside it in the dropdown. */
    readonly note: string;
}

const DEFAULT_MODEL: GeminiModelOption = {
    id: 'gemini-3.5-flash-lite',
    name: 'Gemini 3.5 Flash-Lite',
    note: 'Recommended: fastest, free tier',
};

/** The models admins can choose, default first. All are stable, with no shutdown announced. */
export const GEMINI_MODELS: readonly GeminiModelOption[] = [
    DEFAULT_MODEL,
    { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', note: 'Higher quality, slower, free tier' },
    { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', note: 'Free tier' },
    { id: 'gemini-4-neon', name: 'Gemini 4 Neon', note: 'Paid tier only' },
];

export const DEFAULT_GEMINI_MODEL: string = DEFAULT_MODEL.id;
export const DEFAULT_GEMINI_MODEL_NAME: string = DEFAULT_MODEL.name;

/**
 * Retired ids an older install may have saved, and the listed model each one now uses. Where
 * Google routes the old id, this matches its routing (since 2026-12-01: gemini-2.5-flash to
 * gemini-3.5-flash-lite, gemini-2.5-pro to gemini-3.8-flash). gemini-2.5-flash-lite is not
 * retired, but new Google projects can't call it, so it moves to the default too.
 */
const LEGACY_GEMINI_MODELS: ReadonlyMap<string, string> = new Map([
    ['gemini-1.5-flash', 'gemini-3.5-flash-lite'],
    ['gemini-1.5-pro', 'gemini-3.8-flash'],
    ['gemini-2.0-flash', 'gemini-3.5-flash-lite'],
    ['gemini-2.0-flash-lite', 'gemini-3.5-flash-lite'],
    ['gemini-flash-latest', 'gemini-3.5-flash-lite'],
    ['gemini-2.5-flash', 'gemini-3.5-flash-lite'],
    ['gemini-2.5-flash-lite', 'gemini-3.5-flash-lite'],
    ['gemini-2.5-pro', 'gemini-3.8-flash'],
]);

/** True only for an exact id from GEMINI_MODELS. */
export function isSupportedGeminiModel(id: unknown): id is string {
    return typeof id === 'string' && GEMINI_MODELS.some((m) => m.id === id);
}

/** The retired ids and their replacements, in order. */
export function legacyGeminiModels(): Array<[string, string]> {
    return [...LEGACY_GEMINI_MODELS];
}

/** The listed model a retired id now uses, or undefined when `saved` is not a retired id. */
export function migratedGeminiModel(saved: unknown): string | undefined {
    const target = typeof saved === 'string' ? LEGACY_GEMINI_MODELS.get(saved) : undefined;
    // Checked again so that a replacement later dropped from the list is not a migration at all.
    return isSupportedGeminiModel(target) ? target : undefined;
}

/**
 * The listed model to use for a saved value: a listed id as it is, a retired id migrated, and
 * anything else (unset, unknown or malformed) the default. Never returns an id outside the list.
 */
export function resolveGeminiModel(saved: unknown): string {
    if (isSupportedGeminiModel(saved)) return saved;
    return migratedGeminiModel(saved) ?? DEFAULT_GEMINI_MODEL;
}
