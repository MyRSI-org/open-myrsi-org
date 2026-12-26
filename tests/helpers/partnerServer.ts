import { ApiKeyLookupFailed } from '../../lib/errors';

// The partner organisation as another server, answering a pull with the real serving code: the key check and serveFeed, then
// the statuses GET /api/query?target=feed gives. A test mocks safeShardFetch with it, so the pull under test is the real one
// and everything it learns comes through an HTTP answer, as it does from another person's server.
//
//   vi.mock('../lib/ssrfGuard.js', async (real) => ({ ...(await real<object>()), safeShardFetch: (await import('./helpers/partnerServer')).partnerAnswer }));

/** Every address the pull asked, with whether it sent a key; a test clears it. */
export const asked: Array<{ url: string; key: string | undefined }> = [];

export async function partnerAnswer(url: string, opts: { headers?: Record<string, string> } = {}): Promise<{ status: number; body: string }> {
    const key = opts.headers?.['x-api-key'];
    asked.push({ url, key });
    const { verifyApiKey, getPublicFeedData } = await import('../../lib/db/system');
    const { serveFeed } = await import('../../lib/db/feedGate');
    const { supabase } = await import('../../lib/db/common');
    const say = (status: number, body: unknown) => ({ status, body: JSON.stringify(body) });

    if (!key) return say(401, { message: 'Missing API Key' });
    let row: Awaited<ReturnType<typeof verifyApiKey>>;
    try {
        row = await verifyApiKey(key, 'feed');
    } catch (e) {
        if (e instanceof ApiKeyLookupFailed) return say(503, {});
        throw e;
    }
    if (!row) return say(403, { message: 'Invalid API Key' });
    const since = new URL(url).searchParams.get('since') ?? undefined;
    const out = await serveFeed(row as Parameters<typeof serveFeed>[0], row.organization_id, since, {
        client: supabase as never,
        getFeedData: (s, org, scope) => getPublicFeedData(s, org, scope),
        onTruncated: () => undefined,
    });
    if (out.ok) return say(200, { ...out.payload, fetchedAt: new Date().toISOString() });
    return say(out.reason === 'rate_limited' ? 429 : out.reason === 'unavailable' ? 503 : 403, {});
}
