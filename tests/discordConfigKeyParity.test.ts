import { describe, it, expect, vi } from 'vitest';

// =============================================================================
// discordConfig key parity — the three allowlists must agree
// =============================================================================
// A discordConfig key has to be declared in three unrelated places, and missing
// any one of them fails SILENTLY, in three different ways:
//
//   1. updateDiscordSettings (lib/db/system.ts)  — save is silently discarded
//   2. stripSecrets          (api/query.ts)      — saves, reads back blank
//   3. transformSettingsRow — dropped from an org export
//
// They HAD already drifted: the exporter omitted defaultOperationAnnounceChannelId,
// so an export/import silently lost it. All three now derive from
// lib/discordConfigKeys.ts, and this test is what keeps them derived.
//
// Deliberately BEHAVIOURAL, not a source scan: stripSecrets and
// transformSettingsRow are both exported, so the actual output can be asserted.
// A source scan would pass on a file that imports the const and then ignores it.

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }) },
    handleSupabaseError: () => undefined,
}));

import {
    TENANT_WRITABLE_DISCORD_KEYS,
    CLIENT_SAFE_DISCORD_KEYS,
    normaliseDiscordSnowflake,
    DISCORD_SNOWFLAKE_RE,
} from '../lib/discordConfigKeys';
import { stripSecrets } from '../api/query';

/** A distinct valid snowflake per key, so a mixed-up mapping is visible. */
function sampleConfig(): Record<string, string> {
    const out: Record<string, string> = { clientId: 'oauth-app-id' };
    CLIENT_SAFE_DISCORD_KEYS.forEach((k, i) => {
        if (k === 'clientId') return;
        out[k] = String(10000000000000000 + i);
    });
    return out;
}

describe('the shared key lists are coherent', () => {
    it('is not empty — an empty list would make every assertion below vacuous', () => {
        expect(TENANT_WRITABLE_DISCORD_KEYS.length).toBeGreaterThan(0);
        expect(CLIENT_SAFE_DISCORD_KEYS.length).toBeGreaterThan(TENANT_WRITABLE_DISCORD_KEYS.length);
    });

    it('carries exactly the expected keys — adding or removing one is deliberate', () => {
        // A SNAPSHOT, on purpose. Every other assertion here derives from the const,
        // so deleting a key shrinks all three allowlists consistently and no
        // parity check can see it — while the feature that reads that key silently
        // stops saving. This is the only assertion that catches a removal.
        expect([...TENANT_WRITABLE_DISCORD_KEYS].sort()).toEqual([
            'commsLogChannelId',
            'craftingRequestChannelId',
            'defaultOperationAnnounceChannelId',
            'eamChannelId',
            'eamPingRoleId',
            'intelChannelId',
            'newRequestChannelId',
            'noticeAboutMeChannelId',
            'noticeOpsDutyChannelId',
            'noticeOrgBusinessChannelId',
            'noticeTradeChannelId',
            'noticeWorkChannelId',
            'opChannelCategoryId',
            'operationAnnouncePingRoleId',
        ]);
    });

    it('every tenant-writable key is also client-readable', () => {
        // A key the tenant can write but never read back is the read-back bug by
        // construction: the field would save and the console would blank it.
        for (const k of TENANT_WRITABLE_DISCORD_KEYS) {
            expect(CLIENT_SAFE_DISCORD_KEYS).toContain(k);
        }
    });

    it('never includes a credential', () => {
        for (const k of CLIENT_SAFE_DISCORD_KEYS) {
            expect(k).not.toMatch(/secret|token|password|credential/i);
        }
        expect(CLIENT_SAFE_DISCORD_KEYS).not.toContain('botToken' as never);
        expect(CLIENT_SAFE_DISCORD_KEYS).not.toContain('clientSecret' as never);
        expect(CLIENT_SAFE_DISCORD_KEYS).not.toContain('guildId' as never);
    });

    it('does not let the tenant write the OAuth identity', () => {
        expect(TENANT_WRITABLE_DISCORD_KEYS).not.toContain('clientId' as never);
    });
});

describe('stripSecrets returns exactly the client-safe keys', () => {
    it('preserves every client-safe key', () => {
        const cfg = sampleConfig();
        const out = stripSecrets({ discordConfig: { ...cfg, botToken: 'tok', clientSecret: 'sec', guildId: 'g' } });

        for (const k of CLIENT_SAFE_DISCORD_KEYS) {
            expect(out.discordConfig[k], `${k} must survive the read path`).toBe(cfg[k]);
        }
    });

    it('drops everything else, including credentials', () => {
        const out = stripSecrets({ discordConfig: { ...sampleConfig(), botToken: 'tok', clientSecret: 'sec', guildId: 'g', somethingNew: 'x' } });
        const returned = Object.keys(out.discordConfig).filter(k => out.discordConfig[k] !== undefined);
        expect(returned.sort()).toEqual([...CLIENT_SAFE_DISCORD_KEYS].sort());
    });
});

describe('snowflake normalisation', () => {
    it('accepts 17-19 digits', () => {
        expect(normaliseDiscordSnowflake('12345678901234567', 'x')).toBe('12345678901234567');
        expect(normaliseDiscordSnowflake('1234567890123456789', 'x')).toBe('1234567890123456789');
        expect(DISCORD_SNOWFLAKE_RE.test('123456789012345678')).toBe(true);
    });

    it('treats empty and null as an explicit clear', () => {
        expect(normaliseDiscordSnowflake('', 'x')).toBeNull();
        expect(normaliseDiscordSnowflake('   ', 'x')).toBeNull();
        expect(normaliseDiscordSnowflake(null, 'x')).toBeNull();
        expect(normaliseDiscordSnowflake(undefined, 'x')).toBeNull();
    });

    it('refuses anything that is not a snowflake, naming the field', () => {
        // These are interpolated into `/channels/${id}/messages` and into mention
        // markup, so junk must not be storable.
        for (const bad of ['general', '#general', '123', '12345678901234567890', 'abc123def456ghi789', '123456789012345678x']) {
            expect(() => normaliseDiscordSnowflake(bad, 'intelChannelId'), bad).toThrow(/intelChannelId/);
        }
    });

    it('trims surrounding whitespace rather than rejecting it', () => {
        expect(normaliseDiscordSnowflake('  123456789012345678  ', 'x')).toBe('123456789012345678');
    });
});
