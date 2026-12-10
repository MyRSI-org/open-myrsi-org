
import { GoogleGenAI } from "@google/genai";
import { DossierData } from "../types.js";
import { supabase, saveDossierSummary } from "./db.js";

import { getOrgSecret } from "./secrets.js";
import { log as baseLog } from "./log.js";
import { resolveGeminiModel, migratedGeminiModel, DEFAULT_GEMINI_MODEL, DEFAULT_GEMINI_MODEL_NAME } from "./geminiModels.js";

const log = baseLog.child({ module: 'lib.ai' });

// Both calls below are one-shot prompts awaited inside an RPC, so each is bounded here rather
// than by SDK defaults. From @google/genai 2.29.0 a client with no httpOptions.timeout sends with
// headersTimeout/bodyTimeout 0 — no client-side bound at all, where it used to inherit undici's
// 300s — leaving Google's ~10-minute server cap as the only limit on a hung call. The SDK
// enforces this timeout with its own abort timer, and with no retryOptions there is one attempt.
export const GEMINI_TIMEOUT_MS = 120_000;
// 2.29.0 also re-sends by default while a response ends in finish_reason CONTINUATION, each
// request billed and timed separately and with no cap on the count. One RPC = one request, which
// is also what the per-user AI rate limit counts.
// store:false (2.31.0+) opts each request out of Gemini API request logging and takes precedence
// over the Google project's own logging setting: the prompts carry intel reports, caution notes
// and AAR content, so they are never logged whatever that project is set to. It does not change
// Google's terms for unpaid keys, which let Google use prompt content to improve its products;
// that is why AI Settings warns against a free-tier key for sensitive material.
const ONE_SHOT = { automaticContinuation: false, store: false } as const;

// vertexai:false pins the Gemini Developer API. Without it the SDK honours the
// GOOGLE_GENAI_USE_VERTEXAI / GOOGLE_GENAI_USE_ENTERPRISE env vars, and in that mode `store`
// throws, so every AI call would fail on a stray env var.
// apiVersion pins the API version for the same reason. @google/genai 3.0 moved the Developer API
// default from v1beta to v1 and lets a GOOGLE_GENAI_API_VERSION env var choose it. An in-code
// value beats both, so requests keep going to the v1beta endpoint they are tested against.
// baseUrl pins the host for the same reason. Without it the SDK takes the GOOGLE_GEMINI_BASE_URL
// env var (or an earlier setDefaultBaseUrls call), so a stray value would send every prompt, and
// the org's key in its x-goog-api-key header, to another host.
export const GEMINI_API_VERSION = 'v1beta';
export const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/';
export function geminiClientOptions(apiKey: string) {
    return { apiKey, vertexai: false, apiVersion: GEMINI_API_VERSION, httpOptions: { baseUrl: GEMINI_BASE_URL, timeout: GEMINI_TIMEOUT_MS } };
}
function geminiClient(apiKey: string): GoogleGenAI {
    return new GoogleGenAI(geminiClientOptions(apiKey));
}

// The model to call for the saved aiConfig.model. Only ids from lib/geminiModels.ts are ever sent:
// the SDK puts the id into the request path unencoded, so a saved value outside the list (an old
// install, a hand-edited row) is never passed through. A retired id moves to its replacement, and
// anything else falls back to the default, which is also what the AI settings page then shows.
function pickGeminiModel(saved: unknown): string {
    const model = resolveGeminiModel(saved);
    const migratedFrom = migratedGeminiModel(saved) ? saved as string : undefined;
    if (saved != null && saved !== '' && saved !== model && !migratedFrom) {
        // The saved value itself is not logged: it is unvetted text.
        log.warn('saved gemini model is not supported; using the default', { model });
    }
    // Debug-level + no targetId (per-call intel PII must not sit in plaintext logs).
    log.debug('using gemini model', { model, migratedFrom });
    return model;
}

// Error copy suggests the default model as the alternative, unless the default is the one failing.
function alternativeModel(current: string): string | undefined {
    return current === DEFAULT_GEMINI_MODEL ? undefined : DEFAULT_GEMINI_MODEL_NAME;
}

// Where the key is set. The AI settings page has no key field (see .env.example).
const KEY_IN_ENV = "GEMINI_API_KEY in the server's .env and restart the server";

// Google answers 403 PERMISSION_DENIED with this reason when the key's project has not been
// verified for the free tier. The SDK puts the response body, details included, in the message.
const FREE_TIER_REASON = 'FREE_TIER_VERIFICATION_REQUIRED';
const FREE_TIER_UNVERIFIED = "The Gemini API key's Google project must be verified before it can use the free tier. Verify the project in Google AI Studio, or enable billing on it.";

// Google answers 402 Payment Required when the key's billing account has used up its Prepay
// credits; every key on that billing account then fails until credits are added, so a retry or
// another model will not help. Google documents no error body for it, so the HTTP status the SDK
// puts on its ApiError is what is matched. The copy avoids the words OpAARTab.tsx matches to
// title other errors (quota, not found, permission, ...).
const PREPAY_DEPLETED = "The Gemini API key's billing account has run out of Prepay credits. Add credits, or turn on auto-reload, on the Billing page in Google AI Studio. AI requests will keep failing until credits are added.";
function isPrepayDepletedError(errStatus: unknown): boolean {
    return errStatus === 402 || errStatus === '402';
}

// A bad key is a 400 INVALID_ARGUMENT whose details carry reason API_KEY_INVALID. Other
// INVALID_ARGUMENT errors, such as an oversized or malformed request, are not key problems.
function isInvalidKeyError(errMsg: string): boolean {
    return errMsg.includes('API_KEY_INVALID') || errMsg.includes('API key not valid');
}

export async function generateDossierSummary(dossier: DossierData): Promise<string> {
    // 1. Fetch AI and Branding settings
    const { data: settings, error } = await supabase
        .from('settings')
        .select('key, value')
        .in('key', ['aiConfig', 'brandingConfig']);

    if (error || !settings) {
        log.error('failed to fetch settings', { err: error });
        return "Error: Could not retrieve system configuration.";
    }

    const configMap = settings.reduce((acc: any, curr: any) => {
        acc[curr.key] = curr.value;
        return acc;
    }, {});

    const aiConfig = configMap['aiConfig'];
    const brandingConfig = configMap['brandingConfig'];

    if (!aiConfig?.enabled) {
        return "AI analysis is disabled by administrator.";
    }

    // 2. Validate API Key
    const apiKey = await getOrgSecret('GEMINI_API_KEY');
    // Never log key material (length / prefix is still a partial disclosure).
    // Log only presence, at debug (not on every dossier run in prod).
    log.debug('gemini api key lookup', { found: !!apiKey });
    if (!apiKey) {
        log.warn('gemini api key missing — set GEMINI_API_KEY in the server environment');
        return `System Error: AI Service unreachable (Missing Credentials). Set ${KEY_IN_ENV}.`;
    }

    // 3. Determine Context Variables
    const orgName = brandingConfig?.name || "Organization";
    const str = (v: any, fallback = ''): string => {
        if (v == null) return fallback;
        if (typeof v === 'object') return fallback || String(v);
        return String(v);
    };

    // Prepare data strings with defensive guards
    const reports = Array.isArray(dossier.reports) ? dossier.reports : [];
    const warrants = Array.isArray(dossier.warrants) ? dossier.warrants : [];
    const requests = Array.isArray(dossier.requests) ? dossier.requests : [];
    const operations = Array.isArray(dossier.operations) ? dossier.operations : [];
    const affiliates = Array.isArray(dossier.affiliates) ? dossier.affiliates : [];

    const reportTexts = reports.length > 0
        ? reports.map(r => `- [${str(r.threatLevel)}] ${Array.isArray(r.tags) ? r.tags.join(', ') : ''}: ${str(r.summary)}`).join('\n')
        : "No direct intelligence reports filed.";

    const warrantTexts = warrants.length > 0
        ? warrants.map(w => `- [${str(w.status).toUpperCase()}] Caution Level: ${str(w.action)}. Reason: ${str(w.reason)}`).join('\n')
        : "No active or past caution notes.";

    const requestTexts = requests.length > 0
        ? requests.map(r => `- ${str(r.serviceType)} Request (${str(r.status)}): ${str(r.description).substring(0, 50)}...`).join('\n')
        : "No service request history.";

    const opTexts = operations.length > 0
        ? operations.map(o => `- Operation: ${str(o.name)} (${str(o.type)}) - Status: ${str(o.status)}`).join('\n')
        : "No operation participation history.";

    const affiliateTexts = affiliates.length > 0
        ? affiliates.map(a => `- ${str(a.targetId)} (Threat: ${str(a.threatLevel)})`).join('\n')
        : "No known affiliated individuals.";

    const modelName = pickGeminiModel(aiConfig.model);

    try {
        const ai = geminiClient(apiKey);

        const prompt = `
            You are a military intelligence officer for a private security company (${orgName}).
            Analyze the following internal dossier for target "${dossier.targetId}".
            
            Synthesize a structured tactical dossier report.
            
            Section structure:
            [1.0] TARGET OVERVIEW: Basic summary of identity.
            [2.0] EXECUTIVE SUMMARY: Synthesis of internal data and search findings.
            [3.0] PILLARS OF OPERATION: Notable behaviors identified.
            [4.0] COMMAND STRUCTURE: Member hierarchy or personal rank/role and affiliations.
            [5.0] TACTICAL ANALYSIS: Skill level, ship preferences, and combat effectiveness.
            [6.0] OPERATIONAL ADVISORY: ROE and caution level.
            
            RULES:
            - Plain text with [X.0] headers.
            - Professional, direct, terse.
            - Max 350 words.

            INTERNAL DATA:
            REPORTS: ${reportTexts}
            CAUTION NOTES: ${warrantTexts}
            HISTORY: ${requestTexts}
            OPS: ${opTexts}
            AFFILIATES: ${affiliateTexts}
        `;

        const response = await ai.models.generateContent({
            model: modelName,
            contents: prompt,
            config: ONE_SHOT,
        });

        const summaryText = response.text || "AI failed to generate summary.";

        // Cache result
        await saveDossierSummary(dossier.targetId, summaryText);

        return summaryText;

    } catch (error: any) {
        const errMsg = error.message || '';
        const errStatus = error.status || error.statusCode || error.code || '';
        // Log the curated status/message only — NOT a full own-property dump of the
        // third-party error (the comment below warns it can carry internal request
        // detail; dumping it to logs is the same leak class).
        log.error('gemini api error', { status: errStatus, message: errMsg });

        // The free-tier reason first: it is exact, and the text that comes with it could match one
        // of the looser text checks below.
        if (errMsg.includes(FREE_TIER_REASON)) {
            return `Error: ${FREE_TIER_UNVERIFIED}`;
        }
        // Then depleted Prepay credits, matched on the exact status before any text check.
        if (isPrepayDepletedError(errStatus)) {
            return `Error: ${PREPAY_DEPLETED}`;
        }

        // Then model not found — sunset models return NOT_FOUND and should not be confused with quota issues
        if (errStatus === 404 || errMsg.includes('NOT_FOUND') || errMsg.includes('not found') || errMsg.includes('is not available') || errMsg.includes('deprecated')) {
            const alt = alternativeModel(modelName);
            return `Error: The AI model '${modelName}' was not found or has been retired by Google. ${alt ? `Please switch to '${alt}'` : 'Please choose another model'} in Admin > AI Settings.`;
        }

        // Permission denied
        if (errStatus === 403 || errMsg.includes('PERMISSION_DENIED')) {
            return "Error: The Gemini API key does not have permission for this model. Verify your API key has access to the selected model.";
        }

        // Invalid API key — only check for explicit API_KEY_INVALID, not generic 'invalid'
        if (isInvalidKeyError(errMsg)) {
            return `Error: The configured Gemini API key is invalid. Update ${KEY_IN_ENV}.`;
        }

        // Quota / rate limit — only for genuine 429 or RESOURCE_EXHAUSTED
        if (errStatus === 429 || String(errStatus) === '429' || errMsg.includes('RESOURCE_EXHAUSTED') || (errMsg.includes('429') && errMsg.toLowerCase().includes('quota'))) {
            return "QUOTA_EXCEEDED: AI Analysis throughput has reached its current limit. Operations will resume in the next cycle.";
        }

        // Don't surface the raw third-party (Gemini SDK) error text to the
        // browser — it can carry internal request detail. Log it server-side and
        // return a generic message for the unmatched cases.
        log.error('dossier summary failed', { message: errMsg });
        return 'Error generating tactical summary. Please try again later or check the AI configuration.';
    }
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
}

export interface AARDraftResult {
    summary: string;
    lessonsLearned: string;
}

export async function generateAARSummary(op: AARSourceData): Promise<AARDraftResult> {
    const { data: settings, error } = await supabase
        .from('settings')
        .select('key, value')
        .in('key', ['aiConfig', 'brandingConfig']);
    if (error || !settings) {
        throw new Error('Could not retrieve AI configuration.');
    }

    const configMap = settings.reduce((acc: any, curr: any) => { acc[curr.key] = curr.value; return acc; }, {} as any);
    const aiConfig = configMap['aiConfig'];
    const brandingConfig = configMap['brandingConfig'];

    if (!aiConfig?.enabled) throw new Error('AI analysis is disabled by administrator.');

    const apiKey = await getOrgSecret('GEMINI_API_KEY');
    if (!apiKey) {
        throw new Error(`Missing Gemini API key. Set ${KEY_IN_ENV}.`);
    }

    const orgName = brandingConfig?.name || 'Organization';

    const modelName = pickGeminiModel(aiConfig.model);

    const groupedEntries: Record<string, string[]> = { observation: [], sustain: [], improve: [], action_item: [] };
    for (const e of op.entries || []) {
        const cat = (e.category || 'observation').toLowerCase();
        const bucket = groupedEntries[cat] || groupedEntries.observation;
        const author = e.authorName ? ` (${e.authorName})` : '';
        bucket.push(`- ${e.content}${author}`);
    }
    const fmtBucket = (rows: string[]) => rows.length > 0 ? rows.join('\n') : '(none)';

    const prompt = `
You are an after-action review writer for ${orgName}, a Star Citizen organization. You will draft a concise, factual AAR for the operation below from the structured feedback collected from participants. The output is a draft for human review — be neutral, do not invent details, and do not editorialize beyond what the entries support.

OPERATION:
- Name: ${op.name}
- Type: ${op.type || 'Unspecified'}
- Status: ${op.status || 'Unspecified'}
- Scheduled: ${op.scheduledStart || 'n/a'} → ${op.scheduledEnd || 'n/a'}
- Location: ${op.location || 'n/a'}
- Participants: ${op.participantCount}
- Description: ${op.description || '(none)'}

PARTICIPANT FEEDBACK BY CATEGORY:

OBSERVATIONS:
${fmtBucket(groupedEntries.observation)}

SUSTAIN (what went well):
${fmtBucket(groupedEntries.sustain)}

IMPROVE (what to fix):
${fmtBucket(groupedEntries.improve)}

ACTION ITEMS:
${fmtBucket(groupedEntries.action_item)}

OUTPUT FORMAT — return ONLY a single JSON object, no prose, no code fences:
{
  "summary": "3–5 sentences summarizing what happened, the outcome, and overall effectiveness. Plain text, no markdown.",
  "lessonsLearned": "Bulleted list (one '- ' per line) consolidating the strongest sustain, improve, and action-item themes. 4–8 bullets max."
}

If a section has no entries, infer cautiously from the available information rather than fabricating. If almost no information is available, say so plainly in the summary.
`;

    try {
        const ai = geminiClient(apiKey);
        const response = await ai.models.generateContent({ model: modelName, contents: prompt, config: ONE_SHOT });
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
        log.error('aar gemini error', { status: errStatus, message: errMsg });

        // Some Gemini errors arrive as JSON-stringified payloads in error.message.
        // Try to extract the structured fields so we can match on status text.
        let extractedStatus = '';
        let extractedMessage = '';
        if (errMsg.startsWith('{') || errMsg.includes('"error"')) {
            try {
                const parsed = JSON.parse(errMsg.slice(errMsg.indexOf('{')));
                extractedStatus = parsed?.error?.status || '';
                extractedMessage = parsed?.error?.message || '';
            } catch { /* fall through */ }
        }
        const status = extractedStatus || (typeof errStatus === 'string' ? errStatus : '');
        const alt = alternativeModel(modelName);

        // The free-tier reason first: it is exact, and the text that comes with it could match one
        // of the looser text checks below.
        if (errMsg.includes(FREE_TIER_REASON)) {
            throw new Error(FREE_TIER_UNVERIFIED, { cause: error });
        }
        // Then depleted Prepay credits, matched on the exact status before any text check.
        if (isPrepayDepletedError(errStatus)) {
            throw new Error(PREPAY_DEPLETED, { cause: error });
        }
        if (errStatus === 503 || status === 'UNAVAILABLE' || errMsg.includes('UNAVAILABLE') || errMsg.includes('overloaded')) {
            throw new Error(`Gemini is temporarily overloaded for the configured model (${modelName}). This is usually a brief spike on Google's end — try again in a few minutes, or ${alt ? `switch to a less-busy model (e.g. ${alt})` : 'switch to another model'} in Admin → Integrations → AI Settings.`, { cause: error });
        }
        if (errStatus === 429 || status === 'RESOURCE_EXHAUSTED' || errMsg.includes('RESOURCE_EXHAUSTED') || errMsg.toLowerCase().includes('quota')) {
            throw new Error(`AI quota exceeded for the configured Gemini API key. Wait for the quota to reset (usually within an hour on the free tier) or enable billing on the key's Google project in Google AI Studio.`, { cause: error });
        }
        if (errStatus === 404 || status === 'NOT_FOUND' || errMsg.includes('NOT_FOUND') || errMsg.includes('not found') || errMsg.includes('deprecated')) {
            throw new Error(`AI model "${modelName}" was not found or has been retired by Google. ${alt ? `Switch to a current model (e.g. ${alt})` : 'Switch to another model'} in Admin → Integrations → AI Settings.`, { cause: error });
        }
        if (errStatus === 403 || status === 'PERMISSION_DENIED' || errMsg.includes('PERMISSION_DENIED')) {
            throw new Error(`The configured Gemini API key does not have permission to use "${modelName}". Check in Google AI Studio that the key's project has access to this model, or choose another model in Admin → Integrations → AI Settings.`, { cause: error });
        }
        if (isInvalidKeyError(errMsg)) {
            throw new Error(`The configured Gemini API key is invalid. Update ${KEY_IN_ENV}.`, { cause: error });
        }
        if (errStatus === 500 || status === 'INTERNAL' || errMsg.includes('INTERNAL')) {
            throw new Error(`Gemini returned an internal error. This is on Google's end — try again in a few minutes.`, { cause: error });
        }
        // The matched cases above return curated, actionable text. For anything
        // else, log the real error server-side and surface a generic message
        // rather than the raw third-party error string.
        log.error('draft failed', { message: extractedMessage || errMsg });
        throw new Error('AI draft failed. Please try again later or verify the AI configuration.', { cause: error });
    }
}
