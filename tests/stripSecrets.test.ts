import { describe, it, expect } from 'vitest';
import { stripSecrets } from '../api/query';

// Guards the secret-stripping on the client-facing state payload — including the
// admin_setup_code leak (org-Admin takeover) found in the warrant-data audit.
describe('stripSecrets', () => {
    it('removes the one-time admin_setup_code from the settings blob', () => {
        const out = stripSecrets({ admin_setup_code: { code: 'SETUP-DEADBEEF', created_at: 'now' }, foo: 1 });
        expect(out.admin_setup_code).toBeUndefined();
        expect(out.foo).toBe(1); // benign fields preserved
    });

    it('strips integration secrets but keeps the public bits', () => {
        const out = stripSecrets({
            geminiKey: 'raw-gemini',
            discordConfig: {
                botToken: 'secret-bot',
                clientId: 'cid',
                newRequestChannelId: 'ch',
                intelChannelId: 'ich',
                eamChannelId: 'ech',
                defaultOperationAnnounceChannelId: 'opch',
            },
            aiConfig: { apiKey: 'secret-ai', model: 'gemini' },
            radioConfig: { apiKey: 'lk-key', apiSecret: 'lk-secret', url: 'wss://x', someFlag: true },
        });
        expect(out.geminiKey).toBeUndefined();
        expect(out.discordConfig.botToken).toBeUndefined();
        expect(out.discordConfig.clientId).toBe('cid');
        // All four non-secret channel IDs must survive the allowlist rebuild.
        // defaultOperationAnnounceChannelId was previously dropped here, which
        // made the Admin console field appear to never save (Bug: announcement
        // channel reverts to blank).
        expect(out.discordConfig.newRequestChannelId).toBe('ch');
        expect(out.discordConfig.intelChannelId).toBe('ich');
        expect(out.discordConfig.eamChannelId).toBe('ech');
        expect(out.discordConfig.defaultOperationAnnounceChannelId).toBe('opch');
        expect(out.aiConfig.apiKey).toBeUndefined();
        expect(out.aiConfig.model).toBe('gemini');
        expect(out.aiConfig.enabled).toBe(false);
        expect(out.radioConfig.apiKey).toBeUndefined();
        expect(out.radioConfig.apiSecret).toBeUndefined();
        expect(out.radioConfig.url).toBeUndefined();
        expect(out.radioConfig.configured).toBe(true);
    });

    it('The five notice channel ids survive the read-back, beside a credential that never does', () => {
        const out = stripSecrets({
            discordConfig: {
                botToken: 'secret-bot',
                noticeWorkChannelId: '100000000000000011',
                noticeAboutMeChannelId: '100000000000000012',
                noticeOpsDutyChannelId: '100000000000000013',
                noticeOrgBusinessChannelId: '100000000000000014',
                noticeTradeChannelId: '100000000000000015',
            },
        });
        expect(out.discordConfig.botToken).toBeUndefined();
        expect(out.discordConfig.noticeWorkChannelId).toBe('100000000000000011');
        expect(out.discordConfig.noticeAboutMeChannelId).toBe('100000000000000012');
        expect(out.discordConfig.noticeOpsDutyChannelId).toBe('100000000000000013');
        expect(out.discordConfig.noticeOrgBusinessChannelId).toBe('100000000000000014');
        expect(out.discordConfig.noticeTradeChannelId).toBe('100000000000000015');
    });

    it('rebuilds radioConfig from exactly its four client fields: a future key never rides', () => {
        const out = stripSecrets({
            radioConfig: { channelName: 'dispatch', enabled: true, pttKey: 'KeyV', apiKey: 'k', apiSecret: 's', url: 'wss://x', someFlag: true, webhookToken: 'no', provisionedBy: 'owner' },
        });
        expect(out.radioConfig).toEqual({ channelName: 'dispatch', enabled: true, pttKey: 'KeyV', configured: true });
    });

    it('drops a push-to-talk key that is not a key code, and a non-boolean switch; an unset start net reads empty', () => {
        const out = stripSecrets({ radioConfig: { pttKey: '<img onerror=x>', enabled: 'yes', channelName: 7 } });
        expect(out.radioConfig).toEqual({ channelName: '', configured: false });
    });

    it('strips the Star Comms scok_ key AND shard baseUrl, exposing only configured', () => {
        const out = stripSecrets({
            starCommsConfig: { apiKey: 'scok_live_destructive', baseUrl: 'https://shard.example.org', extra: 'nope' },
        });
        expect(out.starCommsConfig.apiKey).toBeUndefined();
        expect(out.starCommsConfig.baseUrl).toBeUndefined();
        expect(out.starCommsConfig.extra).toBeUndefined(); // strict allowlist rebuild
        expect(out.starCommsConfig).toEqual({ configured: true });
    });

    it('Star Comms configured flag works on the encrypted (client) path where apiKey is ciphertext', () => {
        // client paths call getAllSettings with decryptSecrets:false, so apiKey is `enc:…`
        const out = stripSecrets({ starCommsConfig: { apiKey: 'enc:abc:def:ghi', baseUrl: 'https://shard.example.org' } });
        expect(out.starCommsConfig.apiKey).toBeUndefined();
        expect(out.starCommsConfig).toEqual({ configured: true });
    });

    it('Star Comms reports not-configured when key or URL is missing', () => {
        expect(stripSecrets({ starCommsConfig: { baseUrl: 'https://shard.example.org' } }).starCommsConfig).toEqual({ configured: false });
        expect(stripSecrets({ starCommsConfig: { apiKey: 'scok_x' } }).starCommsConfig).toEqual({ configured: false });
    });

    // The org's OUTBOUND intel-federation clearance ceiling. getAllSettings overlays
    // every settings row into this blob, so intelSharingConfig rode `main` /
    // `settings` / `initial-state` to every authenticated member — the exact value
    // getPublicFeedData deliberately withholds from key-holding allies. It slipped
    // past the scrubSecretKeys denylist for two independent reasons: the key name
    // doesn't match SECRET_KEY_NAME, and — decisively — the scrub only deletes
    // STRING values, while maxShareableClearance is a NUMBER. Hence the
    // unconditional delete, not a bundle slice: no permission tier reads it here.
    it('deletes intelSharingConfig unconditionally (the NUMERIC value scrubSecretKeys cannot catch)', () => {
        const out = stripSecrets({
            intelSharingConfig: { maxShareableClearance: 3 },
            brandingConfig: { name: 'Lyra Org', iconUrl: '/icon.svg' },
        });
        expect(out.intelSharingConfig).toBeUndefined();
        // Not collateral damage: the benign settings keys riding the same blob survive.
        expect(out.brandingConfig).toEqual({ name: 'Lyra Org', iconUrl: '/icon.svg' });
    });

    it('intelSharingConfig goes even when the whole blob is otherwise scrub-proof scalars', () => {
        // Proves the delete is what removes it, not the denylist: every value here is
        // a number, so scrubSecretKeys (string-values-only) touches nothing at all.
        const out = stripSecrets({ intelSharingConfig: { maxShareableClearance: 0 }, dutyTimeoutMinutes: 30 });
        expect(out.intelSharingConfig).toBeUndefined();
        expect(out.dutyTimeoutMinutes).toBe(30);
    });

    it('aiConfig is an allowlist — a future secret-ish field is dropped, not passed through', () => {
        const out = stripSecrets({
            aiConfig: { enabled: true, model: 'gemini', apiKey: 'k', endpoint: 'https://evil', systemPrompt: 'leak' },
        });
        expect(out.aiConfig).toEqual({ enabled: true, model: 'gemini' });
        expect(out.aiConfig.endpoint).toBeUndefined();
        expect(out.aiConfig.systemPrompt).toBeUndefined();
    });

    // The flag is STORED as given (a purpose change and back loses nothing), but the client home
    // reads it from THIS bundle, so the authed read gates it exactly as lib/db/public.ts projects
    // it: only where the purpose answers work. Otherwise a recruiting org whose referral was on
    // earlier draws "Find an org answering now" while its door says it does not answer work —
    // with the tab's switch hidden, so nobody can turn it off.
    describe('publicPageConfig.referral follows the purpose', () => {
        const cfg = (over: Record<string, unknown>) => ({
            publicPageConfig: { enabled: true, listed: true, referral: true, modules: {}, links: [], featuredTestimonialIds: [], ...over },
        });

        // The tab reads Listed from this bundle, so it is the stored switch exactly, the page off included. Mutant: `enabled
        // &&` back in the projection reads it false with the page off.
        it('listed is the stored switch exactly, the page on or off; only a stored `true` is on', () => {
            expect(stripSecrets(cfg({ enabled: false })).publicPageConfig).toMatchObject({ enabled: false, listed: true });
            expect(stripSecrets(cfg({ enabled: true })).publicPageConfig.listed).toBe(true);
            expect(stripSecrets(cfg({ enabled: false, listed: 'true' })).publicPageConfig.listed).toBe(false);
            expect(stripSecrets(cfg({ enabled: true, listed: false })).publicPageConfig.listed).toBe(false);
        });

        it.each(['recruiting', 'presence'])('is false under %s even when stored true', (purpose) => {
            expect(stripSecrets(cfg({ purpose })).publicPageConfig.referral).toBe(false);
            expect(stripSecrets(cfg({ purpose })).publicPageConfig.purpose).toBe(purpose);
        });

        it.each(['client_services', 'both'])('is the stored value under %s', (purpose) => {
            expect(stripSecrets(cfg({ purpose })).publicPageConfig.referral).toBe(true);
            expect(stripSecrets(cfg({ purpose, referral: false })).publicPageConfig.referral).toBe(false);
        });

        it('an absent purpose reads as the default (client_services) — the legacy config keeps its referral', () => {
            const out = stripSecrets(cfg({ purpose: undefined })).publicPageConfig;
            expect(out.purpose).toBe('client_services');
            expect(out.referral).toBe(true);
        });

        it('an unknown purpose word is passed as stored but gates as the default, exactly as the projection reads it', () => {
            const out = stripSecrets(cfg({ purpose: 'mystery' })).publicPageConfig;
            expect(out.purpose).toBe('mystery');
            expect(out.referral).toBe(true);
        });

        it('the gate never widens: referral is a boolean, true only from a stored `true`', () => {
            expect(stripSecrets(cfg({ purpose: 'client_services', referral: 'true' })).publicPageConfig.referral).toBe(false);
            expect(stripSecrets(cfg({ purpose: 'client_services', referral: 1 })).publicPageConfig.referral).toBe(false);
        });
    });

    // The Modules row's blob is an allowlist rebuild of its one key.
    describe('alliancesConfig', () => {
        it('keeps the diplomacy role id and nothing else a hand-edited row holds', () => {
            const out = stripSecrets({ alliancesConfig: { diplomacyRoleId: 9, webhookUrl: 'https://x.example/hook', note: 'secret plans' } });
            expect(out.alliancesConfig).toEqual({ diplomacyRoleId: 9 });
        });

        it.each([['a string', '9'], ['zero', 0], ['a fraction', 1.5], ['a negative', -3], ['an object', { id: 9 }], ['absent', undefined]])('%s reads as unset (null)', (_w, v) => {
            expect(stripSecrets({ alliancesConfig: { diplomacyRoleId: v } }).alliancesConfig).toEqual({ diplomacyRoleId: null });
        });
    });

    // Fleet's claim timer (fleet:set_claim_timer) is an allowlist rebuild of its one key.
    describe('fleetConfig', () => {
        it('keeps the claim timer and nothing else a hand-edited row holds', () => {
            const out = stripSecrets({ fleetConfig: { claimDays: 14, webhookUrl: 'https://x.example/hook', note: 'secret plans' } });
            expect(out.fleetConfig).toEqual({ claimDays: 14 });
        });

        it.each([['a string', '14'], ['zero', 0], ['over 90', 91], ['a fraction', 1.5], ['an object', { d: 3 }], ['absent', undefined]])('%s reads as no timer (null)', (_w, v) => {
            expect(stripSecrets({ fleetConfig: { claimDays: v } }).fleetConfig).toEqual({ claimDays: null });
        });
    });

    // A governmentsConfig row stored before the writer's allowlist rides to every member and Client, so the read
    // rebuilds it to exactly { enabled } by the switch's one rule (enabled exactly true).
    it('governmentsConfig reaches the bundle as exactly { enabled }, by the strict rule', () => {
        const out = stripSecrets({ governmentsConfig: { enabled: true, officeLine: 'on', note: 'kept from v15', seats: [1, 2] } });
        expect(out.governmentsConfig).toEqual({ enabled: true });
        expect(stripSecrets({ governmentsConfig: { enabled: 'true', note: 'x' } }).governmentsConfig).toEqual({ enabled: false });
        expect(stripSecrets({}).governmentsConfig).toBeUndefined();
    });
});
