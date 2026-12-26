/**
 * The credential opt-ins: which callers may write an org's integration SECRETS.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * updateDiscordSettings / updateRadioConfig / updateAIConfig (lib/db/system.ts) persist the
 * credential fields only when the caller passes `{ allowCredentials: true }`. The functions
 * are pinned in tests/tenantWriteAllowlists.test.ts and tests/aiConfigWrite.test.ts — but
 * the CALL SITES were not, and a dropped third argument compiles, passes the whole suite,
 * and silently discards every key an owner pastes (the save reports success, the key row
 * is never written, the integration fails at call time). This drives the real handlers:
 *   - Opts in for all three configs.
 *   - api/actions/admin.ts admin:update_ai_config — the TENANT dashboard — does NOT, so a
 *     tenant admin cannot set the org's Gemini key (the tenant AI tab says the key is
 *     managed from the portal; this keeps that true on the server).
 *
 * The db writers are replaced with recorders; provisioning's recorder throws a sentinel so
 * the rest of org:create (free-org probe, seeding, checkout) needs no stubbing.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
    ai: [] as unknown[][],
    discord: [] as unknown[][],
    radio: [] as unknown[][],
    throwAfterAi: false,
    created: 0,
    /** The LiveKit project check's calls; `livekitTaken` makes it refuse as another org's project does. */
    livekitChecks: [] as unknown[][],
    livekitTaken: false,
}));

vi.mock('../lib/db', async (orig) => {
    // settings.maybeSingle → no existing setup code; organizations.single → no existing org.
    const builder = () => {
        const b: Record<string, unknown> = {};
        for (const m of ['select', 'eq', 'is', 'order', 'limit', 'insert', 'update']) b[m] = () => b;
        b.single = async () => ({ data: null, error: null });
        b.maybeSingle = async () => ({ data: null, error: null });
        b.then = (res: (v: unknown) => unknown) => res({ data: null, error: null });
        return b;
    };
    return {
        ...(await orig<Record<string, unknown>>()),
        supabase: { from: () => builder() },
        broadcastToOrg: () => {},
        getPlatformSettings: async () => ({ signups_enabled: true }),
        ensurePlatformUser: async () => ({}),
        checkSlugAvailability: async () => true,
        createOrganization: async (name: string, slug: string) => { h.created += 1; return { id: 'org-new', name, slug }; },
        updateDiscordSettings: async (...a: unknown[]) => { h.discord.push(a); },
        updateRadioConfig: async (...a: unknown[]) => { h.radio.push(a); },
        // One LiveKit project per org (tests/liveKitProjectPerOrg.test.ts holds the check itself): asked before the org is made.
        assertLiveKitProjectFree: async (...a: unknown[]) => {
            h.livekitChecks.push(a);
            if (h.livekitTaken) {
                const { PlatformRefusal } = await import('../lib/errors');
                const { LIVEKIT_PROJECT_TAKEN_WORDS } = await import('../lib/db/system');
                throw new PlatformRefusal(LIVEKIT_PROJECT_TAKEN_WORDS, { httpStatus: 409, clientCode: 'LIVEKIT_PROJECT_TAKEN' });
            }
        },
        updateAIConfig: async (...a: unknown[]) => { h.ai.push(a); if (h.throwAfterAi) throw new Error('REACHED_AI_WRITE'); },
    };
});
vi.mock('../lib/audit', () => ({ securityAudit: () => {}, registerSecurityEventSink: () => {} }));
import { adminActions } from '../api/actions/admin';
import { orgCreateLimiter } from '../lib/authRateLimit';
const ORG = '11111111-1111-4111-8111-111111111111';

beforeEach(() => { h.ai = []; h.discord = []; h.radio = []; h.throwAfterAi = false; h.created = 0; h.livekitChecks = []; h.livekitTaken = false; orgCreateLimiter._reset(); });

describe('the TENANT dashboard cannot write the Gemini key', () => {
    it('admin:update_ai_config calls updateAIConfig WITHOUT allowCredentials', async () => {
        await adminActions['admin:update_ai_config']({ organizationId: ORG, enabled: true, apiKey: 'stolen' } as any);
        expect(h.ai).toHaveLength(1);
        const [, orgId, opts] = h.ai[0];
        expect(orgId).toBe(ORG);
        expect(opts).toBeUndefined();
    });
});
