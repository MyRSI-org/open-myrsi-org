import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
    pickPublicBranding,
    pickPublicThemeConfig,
    pickPublicPlatformSettings,
    pickTenantPlatformSettings,
    publicDiscordConfig,
    maintenanceBootPayload,
    MAINTENANCE_BOOT_KEYS,
} from '../api/query';

// Pin the UNAUTHENTICATED boot allowlist.
//
// The login/setup boot payload served to a tenant-subdomain visitor BEFORE they
// authenticate goes through these three picker functions. They are a strict
// allowlist: only the explicitly-named keys survive, everything else (including
// keys that don't exist today but might be added to the settings/branding/discord
// blobs tomorrow) MUST be dropped by default.
//
// The failure mode being pinned is the historical warrant-leak class: someone
// adds a new, sensitive settings key (a ToS blob, a duty timeout, an internal
// discord channel id, a feature flag, an API key) to the org config and the
// unauth boot path starts shipping it because the picker silently passed it
// through. We feed each picker a deliberately FAT blob — every legit key PLUS a
// pile of sensitive + made-up-future keys — and assert the OUTPUT key set is
// EXACTLY the allowlist. A picker that switched to a spread/passthrough, or that
// gained a new sensitive key without a conscious review decision, fails here.
//
// LOAD-BEARING CHECK: each assertion is `toEqual(sorted allowlist)` on
// Object.keys(output), not a subset/contains check. If a maintainer changes
// `pickPublicBranding` to `return { ...b }` (the classic regression), the output
// would carry `internalToken`/`termsOfServiceHtml`/the future keys and the
// sorted-key `toEqual` would FAIL — I confirmed this by mentally running the fat
// blob through a spread implementation: it yields ~15 keys vs the 6 expected.

// A blob stuffed with the real public keys + sensitive internals + invented
// future keys. If the picker ever leaks one of the non-allowlisted keys, the
// exact-key-set assertion catches it.
const FAT_BRANDING = {
    // legit public keys (allowlisted)
    name: 'Acme Org',
    iconUrl: '/icon.svg',
    loginTitle: 'Welcome',
    loginSubtitle: 'Sign in',
    themeColor: '#0f172a',
    bootSoundUrl: '/boot.mp3',
    // operational config that must NOT reach a pre-login visitor
    termsOfServiceHtml: '<h1>ToS</h1><p>lots of internal text</p>',
    dutyTimeoutMinutes: 30,
    // Whether the org runs shifts. Whether the anonymous public page may know it is
    // Kestrel's call — until then it fails closed here.
    dutyMode: 'availability',
    soundPackUrl: '/sounds/pack.zip',
    internalNotes: 'do not ship me',
    // a future key someone might add without thinking about the boot path
    futureSecretFlag: true,
    pwaIconUrl: '/pwa.png',
};

const FAT_PLATFORM_SETTINGS = {
    // legit public-facing platform keys (allowlisted)
    maintenance_mode: true,
    maintenance_message: 'brb',
    maintenance_scope: 'tenants_only',
    signups_enabled: false,
    signups_closed_message: 'closed',
    support_discord_url: 'https://discord.gg/x',
    platform_seo_title: 'SEO',
    platform_seo_description: 'desc',
    platform_seo_image: '/og.png',
    force_logout_timestamp: '2026-01-01T00:00:00Z',
    // the two public help links the portal Help view renders as cards (hidden when unset)
    docs_url: 'https://docs.example.invalid/',
    self_host_url: 'https://github.example.invalid/self-host',
    // internal/admin platform settings that must stay server-side
    admin_setup_code: { code: 'SETUP-DEADBEEF' },
    stripe_secret_key: 'sk_live_xxx',
    internal_feature_flags: { betaThing: true },
    platform_admin_uid: 'uid-123',
    // an invented future internal key
    futurePlatformSecret: 'leak-me-not',
};

const FAT_DISCORD = {
    // legit (allowlisted)
    clientId: 'discord-client-id',
    // internal channel ids + secrets that must NEVER reach a visitor
    newRequestChannelId: 'ch-new-req',
    intelChannelId: 'ch-intel',
    eamChannelId: 'ch-eam',
    botToken: 'super-secret-bot-token',
    guildId: 'guild-123',
    futureDiscordSecret: 'leak-me-not',
};

const EXPECTED_BRANDING_KEYS = [
    'name', 'iconUrl', 'loginTitle', 'loginSubtitle', 'themeColor', 'bootSoundUrl',
].sort();
const EXPECTED_PLATFORM_KEYS = [
    'maintenance_mode', 'maintenance_message', 'maintenance_scope',
    'signups_enabled', 'signups_closed_message', 'support_discord_url',
    'platform_seo_title', 'platform_seo_description', 'platform_seo_image',
    'docs_url', 'self_host_url',
].sort();
const EXPECTED_DISCORD_KEYS = ['clientId'];

const sortedKeys = (o: Record<string, unknown>) => Object.keys(o).sort();

describe('unauth boot allowlist — pickPublicBranding', () => {
    it('returns EXACTLY the branding allowlist from a fat blob (future/sensitive keys dropped)', () => {
        const out = pickPublicBranding(FAT_BRANDING);
        expect(sortedKeys(out)).toEqual(EXPECTED_BRANDING_KEYS);
        // spot-check a couple of the dangerous keys are actually gone
        expect((out as any).termsOfServiceHtml).toBeUndefined();
        expect((out as any).futureSecretFlag).toBeUndefined();
        expect((out as any).internalNotes).toBeUndefined();
        // Nothing about duty reaches an unauthenticated visitor.
        expect(out).not.toHaveProperty('dutyMode');
        expect(out).not.toHaveProperty('dutyTimeoutMinutes');
        // allowlisted values pass through unchanged
        expect(out.name).toBe('Acme Org');
    });

    it('omits allowlisted keys that are absent (no undefined placeholders)', () => {
        const out = pickPublicBranding({ name: 'Only Name', futureSecret: 'x' });
        expect(sortedKeys(out)).toEqual(['name']);
    });

    it('returns {} for non-object / nullish input', () => {
        expect(pickPublicBranding(null)).toEqual({});
        expect(pickPublicBranding(undefined)).toEqual({});
        expect(pickPublicBranding('not-an-object')).toEqual({});
    });
});

describe('unauth boot allowlist — pickPublicThemeConfig', () => {
    it('returns EXACTLY { enabled, accent, surface } from a fat blob (future keys dropped, accent normalized)', () => {
        const out = pickPublicThemeConfig({
            enabled: true, accent: '#0EA5E9', surface: 'light',
            internalRampCache: 'x', tokens: { surface: '#fff' }, futureThemeSecret: 'nope',
        });
        expect(sortedKeys(out)).toEqual(['accent', 'enabled', 'surface']);
        expect(out.enabled).toBe(true);
        expect(out.accent).toBe('#0ea5e9');
        expect(out.surface).toBe('light');
        expect((out as any).internalRampCache).toBeUndefined();
        expect((out as any).tokens).toBeUndefined();
    });

    it('returns EXACTLY { enabled, accent } when no surface is stored', () => {
        const out = pickPublicThemeConfig({ enabled: true, accent: '#0EA5E9' });
        expect(sortedKeys(out)).toEqual(['accent', 'enabled']);
    });

    it('carries surface ONLY when it is exactly one of the two ground literals (it lands in a data-ground attribute)', () => {
        expect(pickPublicThemeConfig({ enabled: true, accent: '#0ea5e9', surface: 'dark' }).surface).toBe('dark');
        for (const bad of ['Light', 'LIGHT', ' light', 'light ', 'auto', '', 1, true, null, { toString: () => 'light' }, "light'] , body{display:none} [x='"]) {
            const out = pickPublicThemeConfig({ enabled: true, accent: '#0ea5e9', surface: bad });
            expect(sortedKeys(out), `surface=${JSON.stringify(bad)}`).toEqual(['accent', 'enabled']);
        }
    });

    it('drops an invalid/injection accent and coerces enabled to a strict boolean', () => {
        const out = pickPublicThemeConfig({ enabled: 'yes', accent: 'red;}body{display:none}' });
        expect(out.enabled).toBe(false);
        expect(sortedKeys(out)).toEqual(['enabled']);
    });

    it('returns { enabled: false } for nullish input', () => {
        expect(pickPublicThemeConfig(null)).toEqual({ enabled: false });
        expect(pickPublicThemeConfig(undefined)).toEqual({ enabled: false });
    });
});

describe('unauth boot allowlist — pickPublicPlatformSettings', () => {
    it('returns EXACTLY the platform allowlist from a fat blob (internal/secret keys dropped)', () => {
        const out = pickPublicPlatformSettings(FAT_PLATFORM_SETTINGS);
        expect(sortedKeys(out)).toEqual(EXPECTED_PLATFORM_KEYS);
        // the dangerous platform keys must be gone
        expect((out as any).admin_setup_code).toBeUndefined();
        expect((out as any).stripe_secret_key).toBeUndefined();
        expect((out as any).internal_feature_flags).toBeUndefined();
        expect((out as any).platform_admin_uid).toBeUndefined();
        expect((out as any).futurePlatformSecret).toBeUndefined();
        // the two help links pass through as-is (the client sanitizes before rendering an href)
        expect(out.docs_url).toBe('https://docs.example.invalid/');
        expect(out.self_host_url).toBe('https://github.example.invalid/self-host');
    });

    it('returns {} for non-object / nullish input', () => {
        expect(pickPublicPlatformSettings(null)).toEqual({});
        expect(pickPublicPlatformSettings(undefined)).toEqual({});
    });
});

describe('unauth boot allowlist — publicDiscordConfig', () => {
    const ORIG = process.env.DISCORD_CLIENT_ID;
    beforeEach(() => { delete process.env.DISCORD_CLIENT_ID; });
    afterEach(() => {
        if (ORIG === undefined) delete process.env.DISCORD_CLIENT_ID;
        else process.env.DISCORD_CLIENT_ID = ORIG;
    });

    it('returns ONLY { clientId } from a fat discord config (channel ids + bot token dropped)', () => {
        const out = publicDiscordConfig(FAT_DISCORD);
        expect(sortedKeys(out)).toEqual(EXPECTED_DISCORD_KEYS);
        expect(out.clientId).toBe('discord-client-id');
        // internal channel ids + secrets must never appear
        expect((out as any).newRequestChannelId).toBeUndefined();
        expect((out as any).intelChannelId).toBeUndefined();
        expect((out as any).eamChannelId).toBeUndefined();
        expect((out as any).botToken).toBeUndefined();
        expect((out as any).futureDiscordSecret).toBeUndefined();
    });

    it('still exposes only the clientId key when falling back to the env default', () => {
        process.env.DISCORD_CLIENT_ID = 'env-fallback-id';
        const out = publicDiscordConfig({ botToken: 'secret', intelChannelId: 'ch' });
        expect(sortedKeys(out)).toEqual(EXPECTED_DISCORD_KEYS);
        expect(out.clientId).toBe('env-fallback-id');
    });
});

// The boot of a member maintenance stops. It is built for an AUTHENTICATED caller, so it is pinned here
// beside the unauthenticated pickers it must never outgrow: the org's public branding and theme, the TENANT
// platform settings, and the server's maintenance answer — no currentUser, no org state, no notices,
// nothing from a fat settings blob. The handler-level proof (no getState is read) is
// tests/queryAuthGate.test.ts.
describe('the maintenance boot — pickers only, and the server\'s answer', () => {
    const EXPECTED_TENANT_PLATFORM_KEYS = ['force_logout_timestamp', 'maintenance_message', 'maintenance_mode'];
    // The held boot answers before any identity is read: the signed-out set, never when the platform last signed everyone out.
    const EXPECTED_HELD_PLATFORM_KEYS = ['maintenance_message', 'maintenance_mode'];

    it('returns EXACTLY the maintenance boot keys, each through its picker, from fat inputs', () => {
        // The whole settings blob, as getAllSettings returns it: every row overlaid by key.
        const fatSettings: Record<string, unknown> = {
            brandingConfig: FAT_BRANDING, themeConfig: { enabled: true, accent: '#0EA5E9', internalRampCache: 'x' },
            discordConfig: FAT_DISCORD, hrConfig: { probationDays: 30 },
        };
        const out = maintenanceBootPayload({
            config: { buildVersion: '16.0.0-dev' },
            organizationId: 'org-1',
            slug: 'acme',
            settings: fatSettings,
            platformSettings: FAT_PLATFORM_SETTINGS,
        });
        expect(sortedKeys(out)).toEqual([...MAINTENANCE_BOOT_KEYS].sort());
        expect(sortedKeys(out.brandingConfig as Record<string, unknown>)).toEqual(EXPECTED_BRANDING_KEYS);
        expect(sortedKeys(out.themeConfig as Record<string, unknown>)).toEqual(['accent', 'enabled']);
        expect(sortedKeys(out.platformSettings as Record<string, unknown>)).toEqual(EXPECTED_HELD_PLATFORM_KEYS);
        // Only the server's answer: this caller does not pass, and a bare close has no window to draw.
        expect(out.maintenance).toEqual({ on: true, bypass: false, phase: 'closed', window: null });
        // Nothing beyond the pickers reaches it: no secret, no member, no org state.
        const serialised = JSON.stringify(out);
        for (const leak of ['super-secret-bot-token', 'sk_live_xxx', 'SETUP-DEADBEEF', 'leak-me-not', 'do not ship me', 'probationDays', 'currentUser', '2026-01-01T00:00:00Z']) {
            expect(serialised, leak).not.toContain(leak);
        }
    });

    it('its keys are the unauthenticated boot\'s plus `maintenance` — never wider', () => {
        // The signed-out tenant boot (api/query.ts handleInitialState): config, organizationId, slug,
        // brandingConfig, discordConfig, themeConfig, platformSettings, banNotice (own ban only), maintenance.
        const UNAUTH_TENANT_BOOT_KEYS = new Set(['config', 'organizationId', 'slug', 'brandingConfig', 'discordConfig', 'themeConfig', 'platformSettings', 'banNotice', 'maintenance']);
        for (const key of MAINTENANCE_BOOT_KEYS) expect(UNAUTH_TENANT_BOOT_KEYS.has(key), key).toBe(true);
    });

    it('the tenant platform picker is the narrowest one: no scope, no start, no signups, no SEO', () => {
        expect(sortedKeys(pickTenantPlatformSettings(FAT_PLATFORM_SETTINGS))).toEqual(EXPECTED_TENANT_PLATFORM_KEYS);
        expect(pickTenantPlatformSettings({ maintenance_started_at: '2026-10-02T03:00:00Z', maintenance_scope: 'platform_wide' })).toEqual({});
        expect(pickTenantPlatformSettings(null)).toEqual({});
    });

    describe('the window on the boot: the projection only', () => {
        const NOW = Date.parse('2026-11-10T02:30:00.000Z');
        const FAT_WINDOW_SETTINGS = {
            ...FAT_PLATFORM_SETTINGS,
            maintenance_window: {
                v: 1, id: 'win-secret-id', rev: 7, notice_id: 'notice-secret-id', scope: 'platform_wide',
                pause_at: '2026-11-10T01:30:00.000Z', close_at: '2026-11-10T02:00:00.000Z', expected_end: '2026-11-10T04:00:00.000Z', first_expected_end: '2026-11-10T04:00:00.000Z',
                paused_at: null, closed_at: null, title: 'Moving the database', still_works: 'Nothing else changes.',
                update: { words: 'Copy finished.', at: '2026-11-10T02:20:00.000Z', next_at: null },
                created_at: '2026-11-09T00:00:00.000Z', created_by: 'operator-uid-secret', addedNextYear: 'leak-me-not',
            },
        };

        it('a held caller is told the phase and the public window, never who made it or an id', () => {
            const out = maintenanceBootPayload({ config: {}, organizationId: 'org-1', slug: 'acme', settings: {}, platformSettings: FAT_WINDOW_SETTINGS, nowMs: NOW });
            expect(out.maintenance).toEqual({
                on: true,
                bypass: false,
                phase: 'closed',
                window: {
                    phase: 'closed', pauseAt: '2026-11-10T01:30:00.000Z', closeAt: '2026-11-10T02:00:00.000Z',
                    expectedEnd: '2026-11-10T04:00:00.000Z', firstExpectedEnd: '2026-11-10T04:00:00.000Z',
                    title: 'Moving the database', stillWorks: 'Nothing else changes.',
                    update: { words: 'Copy finished.', at: '2026-11-10T02:20:00.000Z', nextAt: null },
                    reference: 'MNT-20261110',
                },
            });
            const serialised = JSON.stringify(out);
            for (const leak of ['operator-uid-secret', 'win-secret-id', 'notice-secret-id', 'leak-me-not', 'created_by']) {
                expect(serialised, leak).not.toContain(leak);
            }
        });

        it('neither platform picker lets the window out: the `window` on the boot is the only way it travels', () => {
            for (const pick of [pickTenantPlatformSettings, pickPublicPlatformSettings]) {
                const out = pick(FAT_WINDOW_SETTINGS);
                expect(out).not.toHaveProperty('maintenance_window');
            }
        });
    });

    it('survives settings that could not be read (the org name falls back on the client)', () => {
        const out = maintenanceBootPayload({ config: {}, organizationId: 'org-1', slug: 'acme', settings: null, platformSettings: { maintenance_mode: true } });
        expect(out.brandingConfig).toEqual({});
        expect(out.themeConfig).toEqual({ enabled: false });
        expect(out.platformSettings).toEqual({ maintenance_mode: true });
    });
});
