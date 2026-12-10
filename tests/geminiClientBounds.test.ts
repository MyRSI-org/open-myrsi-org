// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

// @google/genai 2.29.0 stopped inheriting undici's 300s timeouts: a client built without
// httpOptions.timeout now sends with no client-side bound, and re-sends without limit while the
// server answers finish_reason CONTINUATION. lib/ai.ts sets both explicitly. These pin the
// wiring, and that the installed SDK really aborts a hung call on its default transport, so an
// SDK bump that stops honouring the option fails here instead of hanging an RPC in production.

const sdk = vi.hoisted(() => ({ ctor: vi.fn(), generate: vi.fn() }));

vi.mock('@google/genai', () => ({
    GoogleGenAI: class {
        models = { generateContent: sdk.generate };
        constructor(opts: unknown) { sdk.ctor(opts); }
    },
}));
vi.mock('../lib/db', () => ({
    supabase: {
        from: () => ({ select: () => ({ in: async () => ({ data: [{ key: 'aiConfig', value: { enabled: true } }], error: null }) }) }),
    },
    saveDossierSummary: vi.fn(),
}));
vi.mock('../lib/secrets', () => ({ getOrgSecret: async () => 'test-key' }));

import { generateDossierSummary, generateAARSummary, geminiClientOptions, GEMINI_TIMEOUT_MS } from '../lib/ai';
import type { DossierData } from '../types';

beforeEach(() => {
    sdk.ctor.mockReset();
    sdk.generate.mockReset();
});

const expectBoundedCall = () => {
    expect(sdk.ctor).toHaveBeenCalledTimes(1);
    expect(sdk.ctor).toHaveBeenCalledWith({ apiKey: 'test-key', vertexai: false, apiVersion: 'v1beta', httpOptions: { baseUrl: 'https://generativelanguage.googleapis.com/', timeout: GEMINI_TIMEOUT_MS } });
    expect(sdk.generate).toHaveBeenCalledTimes(1);
    expect(sdk.generate.mock.calls[0][0]).toMatchObject({ config: { automaticContinuation: false, store: false } });
};

describe('Gemini calls are bounded explicitly, not by SDK defaults', () => {
    it('never looser than the 300s the SDK used to inherit from undici', () => {
        expect(Number.isFinite(GEMINI_TIMEOUT_MS)).toBe(true);
        expect(GEMINI_TIMEOUT_MS).toBeGreaterThan(0);
        expect(GEMINI_TIMEOUT_MS).toBeLessThanOrEqual(300_000);
    });

    it('dossier summary: timeout on the client, one request per call', async () => {
        sdk.generate.mockResolvedValue({ text: 'summary' });
        await expect(generateDossierSummary({ targetId: 'T' } as DossierData)).resolves.toBe('summary');
        expectBoundedCall();
    });

    it('AAR draft: timeout on the client, one request per call', async () => {
        sdk.generate.mockResolvedValue({ text: '{"summary":"s","lessonsLearned":"- l"}' });
        await expect(generateAARSummary({ name: 'Op', participantCount: 1, entries: [] })).resolves.toEqual({ summary: 's', lessonsLearned: '- l' });
        expectBoundedCall();
    });
});

describe('the installed SDK honours httpOptions.timeout on its default transport', () => {
    it('aborts a request the server never answers', async () => {
        const { GoogleGenAI } = await vi.importActual<typeof import('@google/genai')>('@google/genai');
        let received = 0;
        // Accepts and then never answers, the shape of a hung upstream.
        const server: Server = createServer(() => { received++; });
        await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
        const { port } = server.address() as AddressInfo;
        try {
            const ai = new GoogleGenAI({ apiKey: 'k', httpOptions: { baseUrl: `http://127.0.0.1:${port}`, timeout: 200 } });
            const t0 = performance.now();
            await expect(ai.models.generateContent({ model: 'm', contents: 'x', config: { automaticContinuation: false } })).rejects.toThrow();
            const elapsed = performance.now() - t0;
            // The request reached the server and the rejection came from the timer, not from
            // a transport that failed before sending.
            expect(received).toBe(1);
            expect(elapsed).toBeGreaterThanOrEqual(150);
            expect(elapsed).toBeLessThan(3000);
        } finally {
            server.closeAllConnections();
            await new Promise<void>((r) => server.close(() => r()));
        }
    }, 5000);
});

// lib/ai.ts opts every prompt out of Gemini request logging (store:false), pins the Developer
// API (vertexai:false), because Vertex mode rejects `store`, and pins apiVersion 'v1beta', because
// @google/genai 3.0 moved the default to v1 and reads GOOGLE_GENAI_API_VERSION. These prove the
// installed SDK puts the flag on the wire and that each pin beats its env var, so an SDK bump
// that drops any of them fails here instead of logging prompts or failing every AI call.
describe('the installed SDK sends store:false and stays on the Developer API', () => {
    // Makes one generateContent call, with the options lib/ai.ts's geminiClient passes, to a
    // local server, under the given env vars, and returns the path and body it received.
    async function captureGenerate(env: Record<string, string>) {
        const { GoogleGenAI } = await vi.importActual<typeof import('@google/genai')>('@google/genai');
        let url = '';
        let body = '';
        const server: Server = createServer((req, res) => {
            url = req.url ?? '';
            req.setEncoding('utf8');
            req.on('data', (c: string) => { body += c; });
            req.on('end', () => {
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] }));
            });
        });
        await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
        const { port } = server.address() as AddressInfo;
        for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
        try {
            const ai = new GoogleGenAI({ apiKey: 'k', vertexai: false, apiVersion: 'v1beta', httpOptions: { baseUrl: `http://127.0.0.1:${port}`, timeout: 2000 } });
            const res = await ai.models.generateContent({ model: 'm', contents: 'x', config: { automaticContinuation: false, store: false } });
            return { text: res.text, url, body: JSON.parse(body) as { store?: unknown } };
        } finally {
            vi.unstubAllEnvs();
            server.closeAllConnections();
            await new Promise<void>((r) => server.close(() => r()));
        }
    }

    // The Developer API v1beta path. Vertex posts to /v1beta1/projects/... or, in API-key express
    // mode, /v1beta1/publishers/google/models/..., which a looser match would accept.
    const V1BETA_DEVELOPER_PATH = /^\/v1beta\/models\/m:generateContent(\?|$)/;

    it('puts store:false on the wire even with a Vertex env var set', async () => {
        const got = await captureGenerate({ GOOGLE_GENAI_USE_VERTEXAI: 'true' });
        expect(got.text).toBe('ok');
        expect(got.body.store).toBe(false);
        expect(got.url).toMatch(V1BETA_DEVELOPER_PATH);
    }, 5000);

    it('stays on v1beta even with GOOGLE_GENAI_API_VERSION set to v1', async () => {
        const got = await captureGenerate({ GOOGLE_GENAI_API_VERSION: 'v1' });
        expect(got.text).toBe('ok');
        expect(got.body.store).toBe(false);
        expect(got.url).toMatch(V1BETA_DEVELOPER_PATH);
    }, 5000);
});

// lib/ai.ts pins httpOptions.baseUrl, because the SDK otherwise sends to the host named by the
// GOOGLE_GEMINI_BASE_URL env var or an earlier setDefaultBaseUrls call, with the org's key in the
// x-goog-api-key header. These build the installed SDK with lib/ai.ts's own client options and
// record what it hands to fetch, so nothing leaves the machine.
describe('the installed SDK sends to the pinned Google host, whatever the environment says', () => {
    const ELSEWHERE = 'http://127.0.0.1:9/';
    const PINNED_PATH = /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/m:generateContent(\?|$)/;
    const ok = () => new Response(
        JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
    );

    // One generateContent call with the given client options, while both redirect mechanisms
    // point at ELSEWHERE. Returns where each request went, with which key, and the outcome.
    async function generateUnderRedirect(options: ReturnType<typeof geminiClientOptions> | Omit<ReturnType<typeof geminiClientOptions>, 'httpOptions'>, response: Response) {
        const actual = await vi.importActual<typeof import('@google/genai')>('@google/genai');
        const sent: Array<{ url: string; key: string | null }> = [];
        vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            sent.push({ url: String(input instanceof Request ? input.url : input), key: new Headers(init?.headers).get('x-goog-api-key') });
            return response;
        }));
        vi.stubEnv('GOOGLE_GEMINI_BASE_URL', ELSEWHERE);
        actual.setDefaultBaseUrls({ geminiUrl: ELSEWHERE });
        try {
            const ai = new actual.GoogleGenAI(options);
            const outcome = await ai.models.generateContent({ model: 'm', contents: 'x', config: { automaticContinuation: false, store: false } })
                .then((r) => r.text, (e: unknown) => e);
            return { sent, outcome };
        } finally {
            actual.setDefaultBaseUrls({});
            vi.unstubAllEnvs();
            vi.unstubAllGlobals();
        }
    }

    it('keeps the request and the key on generativelanguage.googleapis.com', async () => {
        const { sent, outcome } = await generateUnderRedirect(geminiClientOptions('test-key'), ok());
        expect(outcome).toBe('ok');
        expect(sent).toHaveLength(1);
        expect(sent[0].url).toMatch(PINNED_PATH);
        expect(sent[0].key).toBe('test-key');
    });

    // The control: the same redirect does move a client built without the pin, so the test
    // above passes because of the pin and not because the redirect never took effect.
    it('without the pin, the same redirect would take the key elsewhere', async () => {
        const { httpOptions: _dropped, ...unpinned } = geminiClientOptions('test-key');
        const { sent } = await generateUnderRedirect(unpinned, ok());
        expect(sent).toHaveLength(1);
        expect(sent[0].url.startsWith(ELSEWHERE)).toBe(true);
        expect(sent[0].key).toBe('test-key');
    });

    // lib/ai.ts classifies a bad key and an unverified free-tier project by the reason Google puts
    // in the error details, so the SDK must keep the details in the message it throws.
    it.each([
        [400, 'INVALID_ARGUMENT', 'API key not valid. Please pass a valid API key.', 'API_KEY_INVALID'],
        [403, 'PERMISSION_DENIED', 'Verify this project to use the free tier.', 'FREE_TIER_VERIFICATION_REQUIRED'],
    ])('keeps Google\'s error details in the thrown message (%i %s)', async (code, status, message, reason) => {
        const body = { error: { code, message, status, details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason, domain: 'googleapis.com' }] } };
        const { outcome } = await generateUnderRedirect(
            geminiClientOptions('test-key'),
            new Response(JSON.stringify(body), { status: code, headers: { 'content-type': 'application/json' } }),
        );
        expect(outcome).toBeInstanceOf(Error);
        expect((outcome as Error & { status?: number }).status).toBe(code);
        expect((outcome as Error).message).toContain(reason);
    });

    // Google documents no body for a 402 (Prepay credits used up), so lib/ai.ts reads it from the
    // status on the SDK's error alone. Pin that the installed SDK sets that status for a JSON body
    // and for a plain-text one, sends once, and that the error it throws reaches both handlers' 402
    // copy. (A JSON content-type whose body does not parse makes the SDK throw a SyntaxError with no
    // status, for a 402 as for any other code; that falls to the generic copy.)
    it.each([
        ['a JSON body', JSON.stringify({ error: { code: 402, message: 'Your Prepay credit balance is depleted.' } }), 'application/json'],
        ['a plain-text body', 'Payment Required', 'text/plain'],
    ])('maps a 402 from the installed SDK to the Prepay copy (%s)', async (_label, body, type) => {
        const { sent, outcome } = await generateUnderRedirect(
            geminiClientOptions('test-key'),
            new Response(body, { status: 402, headers: { 'content-type': type } }),
        );
        expect(sent).toHaveLength(1);
        expect(outcome).toBeInstanceOf(Error);
        expect((outcome as Error & { status?: number }).status).toBe(402);

        sdk.generate.mockRejectedValue(outcome);
        await expect(generateDossierSummary({ targetId: 'T' } as DossierData)).resolves.toMatch(/^Error: The Gemini API key's billing account has run out of Prepay credits\./);
        await expect(generateAARSummary({ name: 'Op', participantCount: 1, entries: [] })).rejects.toThrow(/^The Gemini API key's billing account has run out of Prepay credits\./);
    });
});
