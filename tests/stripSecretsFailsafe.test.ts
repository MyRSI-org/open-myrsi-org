import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { stripSecrets } from '../api/query';
import { SECRET_KEY_NAME_RE } from '../lib/secretKeyNames';
import type { BrandingConfig, DiscordConfig, HeroCardConfig, OpenGraphConfig, PublicPageConfig, RadioConfig, SetupState, ThemeConfig, WikiHomeConfig } from '../types';

// Failsafe for the secret-stripping denylist: getAllSettings overlays EVERY
// settings row into the client blob by key, so a future secret-bearing setting
// would ride the authenticated state/settings response by default. stripSecrets
// now drops any top-level STRING value whose key name looks secret-bearing —
// string-guarded so it can never touch the state arrays / *Config objects.

describe('stripSecrets — failsafe for future secret-named settings keys', () => {
    it('drops top-level string values whose key name looks secret-bearing', () => {
        const out = stripSecrets({
            smtp_password: 'hunter2',
            mailgun_api_key: 'key-xxx',
            some_webhook_secret: 'whsec_xxx',
            partner_access_token: 'at_xxx',
            stripe_client_secret: 'cs_xxx',
            // legit scalar fields must survive (names don't match):
            force_logout_timestamp: '2026-06-20T00:00:00Z',
            slug: 'acme',
            organizationId: 'org-1',
        });
        expect(out).not.toHaveProperty('smtp_password');
        expect(out).not.toHaveProperty('mailgun_api_key');
        expect(out).not.toHaveProperty('some_webhook_secret');
        expect(out).not.toHaveProperty('partner_access_token');
        expect(out).not.toHaveProperty('stripe_client_secret');
        expect(out.force_logout_timestamp).toBe('2026-06-20T00:00:00Z');
        expect(out.slug).toBe('acme');
        expect(out.organizationId).toBe('org-1');
    });

    it('never drops non-string state (arrays/objects) even when the key name matches', () => {
        const users = [{ id: 1, name: 'A' }];
        const out = stripSecrets({
            users,
            tokenList: [{ id: 2 }],          // array, not string → kept
            credentialConfig: { a: 1 },      // object, not string → kept
        });
        expect(out.users).toBe(users);
        expect(out.tokenList).toEqual([{ id: 2 }]);
        expect(out.credentialConfig).toEqual({ a: 1 });
    });

    it('still strips the known config secrets (regression guard)', () => {
        const out = stripSecrets({
            geminiKey: 'enc:xxx',
            admin_setup_code: { code: 'SECRET', created_at: 'x' },
            radioConfig: { apiKey: 'k', apiSecret: 's', url: 'https://lk', other: 1 },
            starCommsConfig: { apiKey: 'enc:k', baseUrl: 'https://shard' },
        });
        expect(out).not.toHaveProperty('geminiKey');
        expect(out).not.toHaveProperty('admin_setup_code');
        expect(out.radioConfig).not.toHaveProperty('apiKey');
        expect(out.radioConfig).not.toHaveProperty('apiSecret');
        expect(out.radioConfig.configured).toBe(true);
        expect(out.starCommsConfig).toEqual({ configured: true });
    });

    // Recursion: a secret tucked inside a config blob that is NOT one of the
    // allowlist-rebuilt ones (systemConfig/heroCardConfig/openGraphConfig/
    // wikiHomeConfig/governmentsConfig, or a future one) used to pass through because the
    // denylist only swept top-level scalars. It now recurses into nested plain objects.
    it('drops secret-named string values NESTED inside a pass-through config blob', () => {
        const out = stripSecrets({
            // systemConfig is NO LONGER a valid vehicle for this test — it is deleted
            // unconditionally (see the dedicated test below), so asserting a surviving
            // field on it would assert the opposite of the intended behaviour.
            // heroCardConfig is a genuine pass-through blob and exercises the same path.
            heroCardConfig: { title: 'Rescue', smtp_password: 'hunter2', webhook_secret: 'whsec' },
            openGraphConfig: { title: 'ok', signing_key: 'sk_live' },
        });
        expect(out.heroCardConfig.title).toBe('Rescue');                 // legit field kept
        expect(out.heroCardConfig).not.toHaveProperty('smtp_password');
        expect(out.heroCardConfig).not.toHaveProperty('webhook_secret');
        expect(out.openGraphConfig.title).toBe('ok');
        expect(out.openGraphConfig).not.toHaveProperty('signing_key');
    });

    /**
     * Client-tier fix. Neither key has a reader anywhere in the client tree, and
     * `system_broadcast` is live operational tasking that rode the settings blob to
     * every authenticated browser — clients included. Both are dropped for EVERY
     * caller, admin included, so they are not bundle slices and must not be "fixed"
     * later by adding them to GATED_BUNDLE_SLICES.
     */
    it('drops systemConfig and system_broadcast unconditionally (no client reader in any role)', () => {
        const out = stripSecrets({
            systemConfig: { appUrl: 'https://app.example', welcomeMessage: 'hi' },
            system_broadcast: { id: '123', message: 'Requesting armed assistance to Pyro' },
            brandingConfig: { name: 'Keep me' },
        });
        expect(out).not.toHaveProperty('systemConfig');
        expect(out).not.toHaveProperty('system_broadcast');
        expect(out.brandingConfig.name).toBe('Keep me');   // unrelated blobs untouched
    });

    it('catches the broadened secret key names (bot_token / signing_key / encryption_key / vapid_private)', () => {
        const out = stripSecrets({
            bot_token: 'botsecret',
            signing_key: 'sk',
            encryption_key: 'ek',
            vapid_private_key: 'vp',
        });
        expect(out).not.toHaveProperty('bot_token');
        expect(out).not.toHaveProperty('signing_key');
        expect(out).not.toHaveProperty('encryption_key');
        expect(out).not.toHaveProperty('vapid_private_key');
    });

    // The keyless browser C: the carve-out that kept the publishable key is gone and its opposite stands: no Supabase
    // address or key leaves, by name or by its own shape. The VAPID *public* key is still the browser's and survives (the
    // regex has no bare `key`/`token`/`vapid`).
    it('drops a Supabase address and key wherever they sit, and keeps the VAPID public key', () => {
        const out = stripSecrets({
            config: { buildVersion: '16.0.0', supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'sb_publishable_abcdefghijklmnopqrstuvwxyz0123' },
            supabaseUrl: 'https://x.supabase.co', anon_key: 'eyJ...', stripePublishableKey: 'pk_live_x', service_role: 'eyJ...',
            mapCode: 'sb_secret_abcdefghijklmnopqrstuvwxyz0123',
            pushConfig: { vapidPublicKey: 'BPpub...', vapid_private_key: 'PRIV' },
            currentUser: { id: 1, tokensValidFrom: '2026-01-01T00:00:00Z' },
        });
        expect(out).toEqual({
            config: { buildVersion: '16.0.0' },
            pushConfig: { vapidPublicKey: 'BPpub...' },
            // a user's tokensValidFrom must not be collateral of a bare /token/ match:
            currentUser: { id: 1, tokensValidFrom: '2026-01-01T00:00:00Z' },
        });
    });
});

// Nothing a screen needs is dropped by accident: every stored settings shape the dashboard reads, whole (each typed
// `Required`, so a new field has to be added here to compile), comes back as it went in. The rebuilt blobs (Discord, radio,
// the public page) are rebuilt by their allowlists and must keep every field those name.
describe('the real settings shapes pass the failsafe whole', () => {
    const branding: Required<BrandingConfig> = {
        name: 'Lyra Org', iconUrl: '/icon.svg', notificationSoundUrl: '/n.mp3', themeColor: '#0ea5e9', loginTitle: 'Welcome', loginSubtitle: 'Sign in',
        dutyTimeoutMinutes: 30, dutyMode: 'availability', bootSoundUrl: '/b.mp3', newRequestSoundUrl: '/r.mp3', assignmentSoundUrl: '/a.mp3',
        eamSoundUrl: '/e.mp3', eamTone: 'none', radioMicCueUrl: '/m.mp3', radioSquelchUrl: '/s.mp3', termsOfService: 'Terms',
        termsOfServiceSet: true,
    };
    const theme: Required<ThemeConfig> = { enabled: true, accent: '#0ea5e9', surface: 'dark' };
    const hero: Required<HeroCardConfig> = { backgroundImageUrl: '/bg.png', discordUrl: 'https://discord.gg/x', organizationUrl: 'https://robertsspaceindustries.com/orgs/X', title: 'T', subtitle: 'S' };
    const og: Required<OpenGraphConfig> = { title: 'T', description: 'D', imageUrl: '/og.png', themeColor: '#000000', faviconUrl: '/f.ico', pwaIconUrl: '/p.png', keywords: 'a,b', twitterCard: 'summary' };
    const wikiHome: Required<WikiHomeConfig> = { welcomeContent: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello' }] }] }, featuredPageIds: ['p1'], startHerePageId: 'p1', hideRecentlyUpdated: false, pagesUnchecked: true };
    const discord: Required<DiscordConfig> = {
        clientId: '1', newRequestChannelId: '2', intelChannelId: '3', eamChannelId: '4', defaultOperationAnnounceChannelId: '5', craftingRequestChannelId: '6',
        eamPingRoleId: '7', operationAnnouncePingRoleId: '8', noticeWorkChannelId: '9', noticeAboutMeChannelId: '10', noticeOpsDutyChannelId: '11',
        noticeOrgBusinessChannelId: '12', noticeTradeChannelId: '13', commsLogChannelId: '14', opChannelCategoryId: '15',
    };
    const radio: Required<Omit<RadioConfig, 'configured'>> = { channelName: 'Net 1', enabled: true, pttKey: 'KeyV' };
    const setupState: Required<SetupState> = { startedAt: '2026-01-01T00:00:00Z', completedAt: '2026-01-01T01:00:00Z', completedBy: 6, skipped: false, fresh: true };
    // The retired plate image is dropped from the bundle: every other field the type names survives.
    const publicPage: Required<Omit<PublicPageConfig, 'profileImageUrl'>> = {
        enabled: true, listed: true, purpose: 'client_services', referral: true, tags: ['medical'], founded: 2950, motto: 'M', blurb: 'B', heroImageUrl: '/h.png',
        recruiting: 'Open', discordUrl: 'https://discord.gg/abc', rsiUrl: 'https://robertsspaceindustries.com/orgs/ABC', websiteUrl: 'https://abc.example.org/',
        modules: { stats: true, testimonials: true, services: true, links: true }, links: [], featuredTestimonialIds: ['t1'],
    };

    it('every screen-facing setting survives as stored', () => {
        const stored = {
            brandingConfig: branding, themeConfig: theme, heroCardConfig: hero, openGraphConfig: og, wikiHomeConfig: wikiHome, discordConfig: discord, setupState,
            aiConfig: { enabled: true, model: 'gemini' }, governmentsConfig: { enabled: true }, fleetConfig: { claimDays: 14 }, alliancesConfig: { diplomacyRoleId: 3 },
            hrConfig: { probationDays: 30 }, featuresConfig: { finances: true }, defaultTimezone: 'Australia/Brisbane', externalTools: [{ id: 't1', name: 'Map', url: 'https://map.example' }],
            pushConfig: { vapidPublicKey: 'BPpub...' }, buildVersion: '16.0.0', organizationId: 'org-1', slug: 'lyra', radioConfig: radio,
        };
        const out = stripSecrets(structuredClone(stored));
        expect(out).toEqual({ ...stored, radioConfig: { ...radio, configured: false } });
    });

    it('the public page keeps every field its allowlist names', () => {
        expect(Object.keys(stripSecrets({ publicPageConfig: structuredClone(publicPage) }).publicPageConfig).sort()).toEqual(Object.keys(publicPage).sort());
    });

    // The failsafe reads key NAMES, so a screen's own type could walk into it. Every property the client's types declare is
    // asked here: a string one the failsafe would drop has to be a secret on purpose.
    it('no property the app types declare is dropped by name, but the two that are secrets', () => {
        const files = ['types.ts', ...readdirSync('types').filter((f) => f.endsWith('.ts')).map((f) => path.join('types', f))];
        const dropped = new Set<string>();
        let seen = 0;
        for (const f of files) {
            const source = ts.createSourceFile(f, readFileSync(f, 'utf8'), ts.ScriptTarget.Latest, true);
            const visit = (n: ts.Node): void => {
                if (ts.isPropertySignature(n)) {
                    seen++;
                    const name = n.name.getText(source).replace(/['"]/g, '');
                    if (SECRET_KEY_NAME_RE.test(name) && n.type?.getText(source) !== 'boolean') dropped.add(name);
                }
                ts.forEachChild(n, visit);
            };
            visit(source);
        }
        expect(seen).toBeGreaterThan(3000);
        // apiKey: the AI and Star Comms keys, stripped to a flag above; and Admin's API-key rows (an array, so kept there).
        expect([...dropped]).toEqual(['apiKey']);
    });
});
