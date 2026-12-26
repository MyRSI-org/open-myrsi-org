
import { GoogleGenAI } from "@google/genai";
import { supabase } from "./db.js";

import { getOrgSecret } from "./secrets.js";
import { placeOf } from "./adminConsole/pages.js";
import { textForOutsiders } from "./wiki/textTokens.js";
import { log as baseLog } from "./log.js";
import { resolveGeminiModel } from "./geminiModels.js";

const log = baseLog.child({ module: 'lib.ai' });

/** Where an admin picks the model. */
const AI_PAGE = placeOf('connections.ai');

/**
 * Every prompt as the AI provider receives it: the Discord path's cleaner over the WHOLE text, so each internal link code
 * (`[[kind:id#nid|words]]`, a half one a cut left included) reads as its kind word alone and no id, nid, title or words of a
 * link leave the app. Applied at the send, so no field can miss it.
 */
export const promptForProvider = (prompt: string): string => textForOutsiders(prompt);

// Bound every Gemini call so a hung/never-resolving upstream response can't pin a
// request worker indefinitely. Promise.race frees the worker on timeout; the
// underlying SDK request is best-effort abandoned. Callers surface the friendly
// AI_TIMEOUT branch in their catch.
const AI_GENERATE_TIMEOUT_MS = 90_000;

/**
 * The Gemini API version every call is made on. @google/genai 3 defaults to v1 (2 used v1beta) and reads
 * GOOGLE_GENAI_API_VERSION from the environment; a version given here wins over both, so the endpoint is the one these calls
 * have always used and a saved model that only v1beta serves (a `-latest` or `-preview` name) keeps answering.
 */
const GEMINI_API_VERSION = 'v1beta';
/** The host and the Developer API are fixed here too: a stray setting on the server must never send a prompt, or the key, elsewhere. */
const geminiClient = (apiKey: string): GoogleGenAI =>
    new GoogleGenAI({ apiKey, vertexai: false, apiVersion: GEMINI_API_VERSION, httpOptions: { baseUrl: 'https://generativelanguage.googleapis.com/' } });
function withAiTimeout<T>(p: Promise<T>): Promise<T> {
    return Promise.race([
        p,
        new Promise<T>((_, reject) => {
            const t = setTimeout(() => reject(new Error('AI_TIMEOUT: Gemini request timed out')), AI_GENERATE_TIMEOUT_MS);
            (t as { unref?: () => void }).unref?.();
        }),
    ]);
}

// ── One bounded text call on the org's own AI (the subject file's AI read) ─────────────────────────────

/** Why an AI call gave no text. Each carries the words a member reads (an error is never stored as a summary). */
export type AiFailureKind = 'off' | 'no_key' | 'config' | 'timeout' | 'declined' | 'quota' | 'busy' | 'model' | 'key' | 'setup' | 'failed';
export class AiCallFailure extends Error {
    readonly kind: AiFailureKind;
    constructor(kind: AiFailureKind, words: string, cause?: unknown) {
        super(words, cause === undefined ? undefined : { cause });
        this.name = 'AiCallFailure';
        this.kind = kind;
    }
}

/** The admin's model choice: only an id from lib/geminiModels.ts is ever sent, because the SDK puts it into the request path. */
const modelFrom = resolveGeminiModel;

/** A finish that means the provider would not answer (its safety rules), not that it failed. */
const DECLINED_FINISHES = new Set(['SAFETY', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'RECITATION']);

/** A provider error, in words. Its raw text is never shown: the words name what to do, and who does it. */
function failureOf(error: unknown, model: string): AiCallFailure {
    const e = error as { message?: unknown; status?: unknown; statusCode?: unknown; code?: unknown } | null;
    const msg = String(e?.message ?? '');
    const status = e?.status ?? e?.statusCode ?? e?.code ?? '';
    if (msg.includes('AI_TIMEOUT')) return new AiCallFailure('timeout', 'The AI took too long to answer. Try again shortly.', error);
    // The key's project cannot use the model from here (its region, or billing not set up): no retry answers it.
    if (msg.includes('FAILED_PRECONDITION')) {
        return new AiCallFailure('setup', 'This organisation\'s AI key is for a project that is not set up for this (its region or billing). An admin checks the key in the Admin console, under Connections.', error);
    }
    if (status === 429 || msg.includes('RESOURCE_EXHAUSTED') || msg.toLowerCase().includes('quota')) {
        return new AiCallFailure('quota', 'This organisation\'s AI key has reached its quota. Try again later.', error);
    }
    if (status === 503 || msg.includes('UNAVAILABLE') || msg.includes('overloaded')) {
        return new AiCallFailure('busy', 'The AI is busy right now. Try again in a few minutes.', error);
    }
    if (status === 404 || msg.includes('NOT_FOUND') || msg.includes('not found') || msg.includes('deprecated')) {
        return new AiCallFailure('model', `The AI model "${model}" is not available. An admin picks another in ${AI_PAGE}.`, error);
    }
    if (status === 403 || msg.includes('PERMISSION_DENIED') || msg.includes('API_KEY_INVALID')) {
        return new AiCallFailure('key', 'This organisation\'s AI key was refused. An admin checks it in the Admin console, under Connections.', error);
    }
    return new AiCallFailure('failed', 'The AI could not answer. Try again shortly.', error);
}

/**
 * One text answer from the ORG's own AI: its settings (`aiConfig`: on, and the model) and its own key (`getOrgSecret`, which
 * never falls back to a platform key for an org), bounded by `withAiTimeout`. Every way it gives no text throws an
 * AiCallFailure in words: AI off, no key, a settings read that failed, the timeout, a refusal, the provider's errors. The
 * prompt passes `promptForProvider` at the send and is never logged.
 */
export async function generateOrgText(organizationId: string, prompt: string): Promise<{ text: string; model: string }> {
    if (!organizationId) throw new Error('generateOrgText: organizationId is required');
    const { data, error } = await supabase.from('settings').select('key, value').eq('organization_id', organizationId).eq('key', 'aiConfig').limit(1);
    if (error || !Array.isArray(data)) throw new AiCallFailure('config', 'The AI settings could not be read. Try again.', error ?? undefined);
    const aiConfig = ((data[0] as { value?: unknown } | undefined)?.value ?? null) as { enabled?: unknown; model?: unknown } | null;
    if (!aiConfig || !aiConfig.enabled) throw new AiCallFailure('off', `AI is turned off for this organisation. An admin turns it on in ${AI_PAGE}.`);
    const apiKey = await getOrgSecret(organizationId, 'GEMINI_API_KEY');
    if (!apiKey) throw new AiCallFailure('no_key', 'This organisation has no AI key. An admin adds one in the Admin console, under Connections.');
    const model = modelFrom(aiConfig.model);
    let response: Awaited<ReturnType<GoogleGenAI['models']['generateContent']>>;
    try {
        response = await withAiTimeout(geminiClient(apiKey).models.generateContent({ model, contents: promptForProvider(prompt) }));
    } catch (err) {
        throw failureOf(err, model);
    }
    const text = (typeof response?.text === 'string' ? response.text : '').trim();
    if (!text) {
        const declined = !!response?.promptFeedback?.blockReason || DECLINED_FINISHES.has(String(response?.candidates?.[0]?.finishReason ?? ''));
        throw declined
            ? new AiCallFailure('declined', 'The AI declined to write this read.')
            : new AiCallFailure('failed', 'The AI gave no answer. Try again in a moment.');
    }
    return { text, model };
}

export interface AARSourceData {
    name: string;
    type?: string;
    status?: string;
    description?: string;
    scheduledStart?: string;
    scheduledEnd?: string;
    location?: string;
    participantCount: number;
    entries: { category: string; content: string; authorName?: string }[];
    /** The deterministic facts from the seat log (lib/operations/debriefFacts.ts), when they could be read. */
    facts?: string | null;
}

export interface AARDraftResult {
    summary: string;
    lessonsLearned: string;
}

export async function generateAARSummary(op: AARSourceData, organizationId?: string): Promise<AARDraftResult> {
    // With no org the settings read below would drop its tenant filter under the RLS-bypassing service-role key and build
    // the prompt from whichever org's aiConfig sorted last (and getOrgSecret(undefined, …) would reach the platform key).
    if (!organizationId) throw new Error('generateAARSummary: organizationId is required');
    const { data: settings, error } = await supabase
        .from('settings')
        .select('key, value')
        .eq('organization_id', organizationId)
        .in('key', ['aiConfig', 'brandingConfig']);
    if (error || !settings) {
        throw new Error('Could not retrieve AI configuration.');
    }

    const configMap = settings.reduce((acc: any, curr: any) => { acc[curr.key] = curr.value; return acc; }, {} as any);
    const aiConfig = configMap['aiConfig'];
    const brandingConfig = configMap['brandingConfig'];

    if (!aiConfig?.enabled) throw new Error('AI analysis is disabled by administrator.');

    const apiKey = await getOrgSecret(organizationId, 'GEMINI_API_KEY');
    if (!apiKey) {
        throw new Error('Missing Gemini API key. An admin adds one in the Admin console, under Connections.');
    }

    const orgName = brandingConfig?.name || 'Organization';

    const modelName = resolveGeminiModel(aiConfig.model);

    const groupedEntries: Record<string, string[]> = { observation: [], sustain: [], improve: [], action_item: [] };
    for (const e of op.entries || []) {
        const cat = (e.category || 'observation').toLowerCase();
        const bucket = groupedEntries[cat] || groupedEntries.observation;
        const author = e.authorName ? ` (${e.authorName})` : '';
        bucket.push(`- ${e.content}${author}`);
    }
    const fmtBucket = (rows: string[]) => rows.length > 0 ? rows.join('\n') : '(none)';

    const prompt = `
You are an after-action review writer for ${orgName}, a Star Citizen organization. You will draft a concise, factual AAR for the operation below from the structured feedback collected from participants. The output is a draft for human review. Be neutral, do not invent details, and do not editorialize beyond what the entries support.

OPERATION:
- Name: ${op.name}
- Type: ${op.type || 'Unspecified'}
- Status: ${op.status || 'Unspecified'}
- Scheduled: ${op.scheduledStart || 'n/a'} → ${op.scheduledEnd || 'n/a'}
- Location: ${op.location || 'n/a'}
- Participants: ${op.participantCount}
- Description: ${op.description || '(none)'}
- Recorded facts (from the seat log; treat as true): ${op.facts || '(none recorded)'}

PARTICIPANT FEEDBACK BY CATEGORY:

OBSERVATIONS:
${fmtBucket(groupedEntries.observation)}

SUSTAIN (what went well):
${fmtBucket(groupedEntries.sustain)}

IMPROVE (what to fix):
${fmtBucket(groupedEntries.improve)}

ACTION ITEMS:
${fmtBucket(groupedEntries.action_item)}

OUTPUT FORMAT: return ONLY a single JSON object, no prose, no code fences:
{
  "summary": "3–5 sentences summarizing what happened, the outcome, and overall effectiveness. Plain text, no markdown.",
  "lessonsLearned": "Bulleted list (one '- ' per line) consolidating the strongest sustain, improve, and action-item themes. 4–8 bullets max."
}

If a section has no entries, infer cautiously from the available information rather than fabricating. If almost no information is available, say so plainly in the summary.
`;

    try {
        const ai = geminiClient(apiKey);
        const response = await withAiTimeout(ai.models.generateContent({ model: modelName, contents: promptForProvider(prompt) }));
        const text = (response.text || '').trim();

        let summary = '';
        let lessons = '';
        const cleaned = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim();
        try {
            const parsed = JSON.parse(cleaned);
            summary = String(parsed.summary || '').trim();
            lessons = String(parsed.lessonsLearned || '').trim();
        } catch {
            summary = cleaned;
            lessons = '';
        }
        if (!summary && !lessons) throw new Error('AI returned empty draft.');
        return { summary, lessonsLearned: lessons };
    } catch (error: any) {
        const errMsg = String(error?.message || '');
        const errStatus = error?.status || error?.statusCode || error?.code || '';

        // Some Gemini errors arrive as JSON-stringified payloads in error.message.
        // Try to extract the structured status so we can match on its text.
        let extractedStatus = '';
        if (errMsg.startsWith('{') || errMsg.includes('"error"')) {
            try {
                const parsed = JSON.parse(errMsg.slice(errMsg.indexOf('{')));
                extractedStatus = typeof parsed?.error?.status === 'string' ? parsed.error.status : '';
            } catch { /* fall through */ }
        }
        const status = extractedStatus || (typeof errStatus === 'string' ? errStatus : '');
        // The provider's words go nowhere, the log included: its status and its enum name the fault.
        log.warn('the AI draft failed', {
            organizationId, status: typeof errStatus === 'number' ? errStatus : null, code: /^[A-Z_]{1,40}$/.test(status) ? status : null,
        });

        if (errMsg.includes('AI_TIMEOUT')) {
            throw new Error('The AI request timed out. Try again shortly, or switch to a faster model (e.g. Gemini 2.5 Flash) in ' + AI_PAGE + '.', { cause: error });
        }
        if (errStatus === 503 || status === 'UNAVAILABLE' || errMsg.includes('UNAVAILABLE') || errMsg.includes('overloaded')) {
            throw new Error(`Gemini is temporarily overloaded for the configured model (${modelName}). This is usually a brief spike on Google's end. Try again in a few minutes, or switch to a less-busy model (e.g. Gemini 2.5 Flash) in ${AI_PAGE}.`, { cause: error });
        }
        if (errStatus === 429 || status === 'RESOURCE_EXHAUSTED' || errMsg.includes('RESOURCE_EXHAUSTED') || errMsg.toLowerCase().includes('quota')) {
            throw new Error(`AI quota exceeded for the configured Gemini API key. Wait for the quota to reset (usually within an hour on the free tier), or ask an admin to change the key in the Admin console, under Connections.`, { cause: error });
        }
        if (errStatus === 404 || status === 'NOT_FOUND' || errMsg.includes('NOT_FOUND') || errMsg.includes('not found') || errMsg.includes('deprecated')) {
            throw new Error(`AI model "${modelName}" was not found or has been retired by Google. Switch to a current model (e.g. Gemini 2.5 Flash) in ${AI_PAGE}.`, { cause: error });
        }
        if (errStatus === 403 || status === 'PERMISSION_DENIED' || errMsg.includes('PERMISSION_DENIED')) {
            throw new Error(`The configured Gemini API key does not have permission to use "${modelName}". An admin can check the key's access in the Admin console, under Connections.`, { cause: error });
        }
        if (status === 'INVALID_ARGUMENT' || errMsg.includes('API_KEY_INVALID')) {
            throw new Error('The configured Gemini API key is invalid. An admin can update it in the Admin console, under Connections.', { cause: error });
        }
        if (errStatus === 500 || status === 'INTERNAL' || errMsg.includes('INTERNAL')) {
            throw new Error(`Gemini returned an internal error. This is on Google's end. Try again in a few minutes.`, { cause: error });
        }
        throw new Error('The AI could not write the draft. Try again shortly.', { cause: error });
    }
}
