import { DEFAULT_GEMINI_MODEL, GEMINI_MODELS, resolveGeminiModel } from '../../../../../lib/geminiModels';

/**
 * Connections › AI: the models the page offers and what the key's state says. The key itself is never here: the page reads
 * only whether one is saved, from console_home's connections fact ('own_key' | 'not_set_up'). Each write sends ONE field (`{
 * enabled }` or `{ model }`); the server merges it into the stored blob (lib/db/system.ts updateAIConfig, an allowlist of
 * enabled, model and provider; never the key on this route).
 */
export const AI_MODELS: ReadonlyArray<{ value: string; title: string; sentence: string; consequence: string | null }> =
    GEMINI_MODELS.map((m) => ({ value: m.id, title: m.name, sentence: `${m.note}.`, consequence: null }));

export type AiModel = string;

export const DEFAULT_AI_MODEL: AiModel = DEFAULT_GEMINI_MODEL;

/** The model the page shows chosen: the one the server calls for this saved value (a retired one shows its replacement). */
export const chosenModel = (saved: string | undefined | null): AiModel => resolveGeminiModel(saved);

export type AiKeyFact = 'own_key' | 'not_set_up' | 'unavailable' | 'loading';

export const AI_KEY_WORDS = {
    own_key: { title: 'Your own key is saved.', body: 'It is kept in the Admin console, under Connections and never shown here.' },
    not_set_up: { title: 'No AI key yet.', body: 'Summaries and drafts wait until an admin adds a Gemini key in the Admin console, under Connections.' },
    unavailable: 'Couldn’t check the key.',
} as const;
