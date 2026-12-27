import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FakePostgrest } from './helpers/fakePostgrest';

// =============================================================================
// Settings and secrets read by the field each caller uses.
//
// The org's `settings` rows are config blobs (discordConfig with its credentials and fifteen channel ids, radioConfig with the
// LiveKit key and secret, brandingConfig with the terms of service, and the rest). Each reader below used to take whole blobs to
// use one or two fields of one of them: getOrgSecret read five whole blobs for one field, the comms log mirror read the whole
// discordConfig every minute for its channel id, the duty reads the whole brandingConfig (terms included) for two fields, and a
// member's answer read every settings row, the server-only ones too, to keep the member-visible ones. Each now reads the fields
// it uses by JSON path (`->`, so a field keeps its JSON type), the paired secrets in one statement, and the member and signed-out
// reads only the keys their answers keep.
//
// On the fake PostgREST with `project` and `projectEmbeds` on (each answer only what its select names, a JSON path answered as
// Postgres answers it over jsonb; tests/egressMeter.test.ts holds the fake to Postgres's own answers), each reader is run against
// its base code, kept here verbatim with its select as a frozen string (`old*`), over the same rows:
//   1. the answer is deep-equal, for every shape a row can hold (the seeded org; numbers stored by hand; empty and blank tokens;
//      a corrupt ciphertext; a value that is null, a string or an array; a missing row; a failed read, a missing table);
//   2. the bytes the database sends back (tests/helpers/egressMeter.ts, JSON body bytes): "reads N, was M", M measured by
//      running this file's measures at perf-w6/meter (the base code plus the meter) and frozen below.
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const h = vi.hoisted(() => ({ fake: null as unknown as FakePostgrest, guarded: [] as Array<{ credential: string; organizationId?: string }> }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    h.fake = makeFakePostgrest();
    return {
        supabase: h.fake.supabase,
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/discordRestGuard.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/discordRestGuard.js')>()),
    noteDiscordCredential: (credential: string, ctx: { organizationId?: string }) => { h.guarded.push({ credential, organizationId: ctx?.organizationId }); },
}));

const { supabase } = await import('../lib/supabaseServer.js');
const { meterOf } = await import('./helpers/egressMeter');
const { encryptSecret, decryptSecret, decryptConfigSecrets } = await import('../lib/crypto');
const { noteDiscordCredential } = await import('../lib/discordRestGuard.js');
const secrets = await import('../lib/secrets');
const { readDutySettings } = await import('../lib/db/duty');
const { readWeekDutyMode, weekDutyRows } = await import('../lib/db/dutyCover');
const { dutySettingsOf, dutyModeOf } = await import('../lib/duty');
const { logChannelOf } = await import('../lib/db/sweeps/commsLogMirror');
const { readOpCategory } = await import('../lib/commsBot/opChannels');
const { getDefaultAnnounceChannelId } = await import('../api/cron_reminders');
const { readNoticeChannel } = await import('../lib/db/notificationRooms');
const { readOrgHasBot } = await import('../lib/db/notificationPrefs');
const { readNewRequestPostSettings } = await import('../api/actions/requests');
const { readBulletinPostSettings } = await import('../lib/db/intelNotices');
const system = await import('../lib/db/system');
const { MEMBER_VISIBLE_SETTING_KEYS, SERVER_ONLY_SETTING_KEYS, memberSettingsOf } = await import('../lib/settingsKeys');
const { NOTICE_ROUTES, noticeRouteFor } = await import('../lib/alertRoutes');
const { readDocumentSettings } = await import('../lib/db/publicCaches');
const { cache } = await import('../lib/cache');
const { DISCORD_SNOWFLAKE_RE } = await import('../lib/discordConfigKeys');
/** The mirror's and the op channels' own test (lib/db/sweeps/commsLogMirror.ts, lib/commsBot/opChannels.ts). */
const SNOWFLAKE = /^[0-9]{17,20}$/;

type Row = Record<string, unknown>;
const snow = (n: number) => `7000000000000${String(n).padStart(5, '0')}`;
const TERMS = 'These are the terms of service of the organisation, which every member reads before joining. '.repeat(70).slice(0, 6144);
const CORRUPT = 'enc:AAAAAAAAAAAAAAAAAAAAAA==:BBBBBBBBBBBBBBBBBBBBBB==:Q09SUlVQVA==';

/** The org's settings as a live org holds them: the seeder's defaults grown by an owner who set everything up. */
function orgRows(org: string): Row[] {
    const discordConfig: Row = {
        enabled: true, clientId: snow(1), clientSecret: encryptSecret('discord-client-secret-abcdefghijklmnop'),
        botToken: encryptSecret('MTIzNDU2Nzg5MDEyMzQ1Njc4-GhIjKl-bot-token-abcdefghijklmnopqrstuvwxyz0123'), guildId: snow(2),
        newRequestChannelId: snow(3), intelChannelId: snow(4), defaultOperationAnnounceChannelId: snow(5), eamChannelId: snow(6),
        craftingRequestChannelId: snow(7), noticeWorkChannelId: snow(8), noticeAboutMeChannelId: snow(9), noticeOpsDutyChannelId: snow(10),
        noticeOrgBusinessChannelId: snow(11), noticeTradeChannelId: snow(12), commsLogChannelId: snow(13), opChannelCategoryId: snow(14),
        verifiedRoleId: snow(15),
    };
    const v: Record<string, unknown> = {
        brandingConfig: {
            name: 'Crimson Wing', iconUrl: 'https://cdn.example.org/crimson/icon.png', dutyMode: 'watches', dutyTimeoutMinutes: 45,
            bootSoundUrl: 'https://www.myinstants.com/media/sounds/death-stranding-build-open.mp3',
            newRequestSoundUrl: 'https://www.myinstants.com/media/sounds/police-radio-chirp.mp3',
            assignmentSoundUrl: 'https://www.myinstants.com/media/sounds/formula-1-radio-notification.mp3',
            radioMicCueUrl: 'https://www.myinstants.com/media/sounds/tick-deepfrozenapps-397275646-2.mp3',
            radioSquelchUrl: 'https://www.myinstants.com/media/sounds/rto.mp3', primaryColor: '#c0392b', termsOfService: TERMS,
        },
        discordConfig,
        radioConfig: { enabled: true, apiKey: encryptSecret('APIabcdefghijkl'), apiSecret: encryptSecret('secret-abcdefghijklmnopqrstuvwxyz0123456789'), url: 'wss://crimson.livekit.cloud' },
        starCommsConfig: { enabled: true, apiKey: encryptSecret('scok_live_abcdefghijklmnopqrstuvwxyz'), baseUrl: 'https://shard.example.org' },
        aiConfig: { enabled: true, model: 'gemini-2.0-flash' },
        geminiKey: encryptSecret('AIzaSyabcdefghijklmnopqrstuvwxyz0123456'),
        themeConfig: { enabled: true, accent: '#c0392b', ground: 'dark' },
        openGraphConfig: { title: 'Crimson Wing', description: 'A Star Citizen organisation.', imageUrl: 'https://cdn.example.org/crimson/og.png', pwaIconUrl: 'https://cdn.example.org/crimson/pwa.png' },
        heroCardConfig: { title: 'Welcome', subtitle: 'Fly with us' },
        publicPageConfig: { enabled: true, purpose: 'recruiting', about: 'We fly together. '.repeat(20) },
        wikiHomeConfig: { pageId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', welcomeContent: '<p>Welcome aboard.</p>'.repeat(40) },
        governmentsConfig: { enabled: true },
        operationsConfig: { defaultBriefingMinutes: 15 },
        fleetConfig: { enabled: true }, alliancesConfig: { enabled: true },
        hrConfig: { probationDays: 30 }, financesConfig: { currency: 'aUEC' },
        setupState: { stage: 'done', completedAt: '2026-11-01T10:00:00.000Z' },
        systemConfig: { appUrl: 'https://crimson.myrsi.org', welcomeMessage: 'Welcome to the dashboard.' },
        admin_setup_code: { code: 'SETUP-ABCDEF-123456', created_at: '2026-10-01T00:00:00.000Z' },
        intelSharingConfig: { ceiling: 2 },
        system_broadcast: { text: 'Maintenance tonight at 22:00.', at: '2026-12-01T00:00:00.000Z' },
        active_eam: { id: 'eam-1' },
        brandingMove: { movedAt: '2026-11-20T00:00:00.000Z', fields: ['about', 'iconUrl'] },
        peopleOpsRecusal: { scope: 'chain', unitIds: [1, 2, 3] },
    };
    return Object.entries(v).map(([key, value]) => ({ organization_id: org, key, value }));
}

/** Another org's rows and the platform's own (no org), so a reader that lost its scope would show it. */
/** JavaScript's trim whitespace, as 074's settings_member_value spells it (the PGlite proof holds the two equal). */
const TRIM_ONLY = /^[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]*$/;
/** 074's computed field `settings_member_value`, as the database answers it: the fake holds it as a column of each row. */
function memberValueOf(r: Row): unknown {
    const v = r.value;
    if (r.key !== 'brandingConfig' || !v || typeof v !== 'object' || Array.isArray(v)) return v;
    const { termsOfService, termsOfServiceSet: _stored, ...rest } = v as Row;
    void _stored;
    return { ...rest, termsOfServiceSet: typeof termsOfService === 'string' && !TRIM_ONLY.test(termsOfService) };
}

function seed(rows: Row[] = orgRows(ORG)) {
    h.fake.reset();
    h.fake.project = true;
    h.fake.projectEmbeds = true;
    const all: Row[] = [
        ...rows,
        ...orgRows(OTHER).map((r) => (r.key === 'discordConfig' ? { ...r, value: { ...(r.value as Row), commsLogChannelId: snow(99) } } : r)),
        { organization_id: null, key: 'brandingConfig', value: { name: 'MyRSI', iconUrl: '/icon.svg' } },
        { organization_id: null, key: 'themeConfig', value: { enabled: false } },
    ];
    h.fake.tables.settings = all.map((r) => ({ ...r, settings_member_value: memberValueOf(r) }));
    h.guarded.length = 0;
    cache.clear();
    system._resetMemberValueForTests();
}

/** The org's rows with one key's value replaced (or the row removed, for `undefined`). */
function withValue(key: string, value: unknown): Row[] {
    const rows = orgRows(ORG).filter((r) => r.key !== key);
    return value === undefined ? rows : [...rows, { organization_id: ORG, key, value }];
}
const withDiscord = (patch: Row) => withValue('discordConfig', { ...(orgRows(ORG).find((r) => r.key === 'discordConfig')!.value as Row), ...patch });
const withBranding = (patch: Row) => withValue('brandingConfig', { ...(orgRows(ORG).find((r) => r.key === 'brandingConfig')!.value as Row), ...patch });

/** The shapes a row can hold, each an org's whole settings. */
const VARIANTS: Array<[string, () => Row[]]> = [
    ['the seeded org', () => orgRows(ORG)],
    ['no settings rows at all', () => []],
    ['ids and tokens stored by hand as numbers', () => withDiscord({ commsLogChannelId: 7e17, opChannelCategoryId: 7.1e17, newRequestChannelId: 3, intelChannelId: 4, defaultOperationAnnounceChannelId: 5, noticeWorkChannelId: 8, botToken: 12345, guildId: 2 })],
    ['blank and empty values', () => withDiscord({ commsLogChannelId: '', opChannelCategoryId: ' ', newRequestChannelId: '', botToken: '   ', clientId: '', noticeWorkChannelId: '  ' + snow(8) + ' ' })],
    ['ids that are not snowflakes', () => withDiscord({ commsLogChannelId: 'general', opChannelCategoryId: '12', noticeWorkChannelId: 'x'.repeat(30) })],
    ['a corrupt ciphertext', () => withValue('radioConfig', { apiKey: CORRUPT, apiSecret: encryptSecret('s'), url: 'wss://lk.example.org' })],
    ['JSON nulls in the fields', () => withDiscord({ commsLogChannelId: null, botToken: null, guildId: null, newRequestChannelId: null, intelChannelId: null })],
    ['discordConfig is a JSON null', () => withValue('discordConfig', null)],
    ['discordConfig is a string', () => withValue('discordConfig', 'not a blob')],
    ['discordConfig is an array', () => withValue('discordConfig', [{ commsLogChannelId: snow(13), botToken: 'x' }])],
    ['no discordConfig row', () => withValue('discordConfig', undefined)],
    ['no brandingConfig row', () => withValue('brandingConfig', undefined)],
    ['brandingConfig is a JSON null', () => withValue('brandingConfig', null)],
    ['brandingConfig is a string', () => withValue('brandingConfig', 'Crimson')],
    ['a name and icon of other types', () => withBranding({ name: 42, iconUrl: '/relative.png' })],
    ['duty fields of other types', () => withBranding({ dutyMode: 'shifts-of-sorts', dutyTimeoutMinutes: '45' })],
    ['duty fields out of band', () => withBranding({ dutyMode: 'off', dutyTimeoutMinutes: 7.9e6 })],
    ['the dedicated Gemini key as an object', () => [...withValue('geminiKey', { key: encryptSecret('AIza-object-key') })]],
    ['the Gemini key on aiConfig alone', () => [...withValue('geminiKey', undefined).filter((r) => r.key !== 'aiConfig'), { organization_id: ORG, key: 'aiConfig', value: { enabled: true, apiKey: encryptSecret('AIza-ai-config') } }]],
    ['no LiveKit url', () => withValue('radioConfig', { apiKey: encryptSecret('k'), apiSecret: encryptSecret('s') })],
];

/** A reader's answer, or the words it threw (the same refusal is the same answer). */
async function answerOf<T>(read: () => Promise<T>): Promise<{ ok: T } | { threw: string }> {
    try { return { ok: await read() }; } catch (e) { return { threw: String((e as { message?: unknown })?.message ?? e) }; }
}

/** The settings bytes and statements of one reader's run on the seeded org. */
async function measure(read: () => Promise<unknown>): Promise<{ bytes: number; statements: number }> {
    seed();
    const mark = h.fake.calls.length;
    await read();
    const m = meterOf(h.fake, { from: mark });
    const out = { bytes: m.tables.settings?.body ?? 0, statements: m.tables.settings?.calls ?? 0 };
    return out;
}

// ── The base code, verbatim (each select frozen as it was) ─────────────────────────────────────────────────────────────

function oldReadSecretValue(raw: unknown, decrypt: (v: string) => unknown = decryptSecret): string | null {
    if (typeof raw !== 'string' || raw === '') return null;
    try { const out = decrypt(raw); return typeof out === 'string' && out !== '' ? out : null; } catch { return null; }
}
function oldReadConfigField(configKey: string, blob: unknown, field: string): string | null {
    if (!blob || typeof blob !== 'object') return null;
    const raw = (blob as Record<string, unknown>)[field];
    return oldReadSecretValue(raw, (v) => decryptConfigSecrets(configKey, { [field]: v })[field]);
}
function oldTellGuard(organizationId: string, botToken: string | null) { if (botToken) noteDiscordCredential(`Bot ${botToken}`, { organizationId }); return botToken; }
const OLD_FIELDS: Record<string, readonly [string, string]> = {
    DISCORD_CLIENT_ID: ['discordConfig', 'clientId'], DISCORD_CLIENT_SECRET: ['discordConfig', 'clientSecret'], DISCORD_BOT_TOKEN: ['discordConfig', 'botToken'],
    DISCORD_GUILD_ID: ['discordConfig', 'guildId'], LIVEKIT_API_KEY: ['radioConfig', 'apiKey'], LIVEKIT_API_SECRET: ['radioConfig', 'apiSecret'],
    LIVEKIT_URL: ['radioConfig', 'url'], STARCOMMS_API_KEY: ['starCommsConfig', 'apiKey'], STARCOMMS_BASE_URL: ['starCommsConfig', 'baseUrl'],
};
const OLD_SECRET_SELECT = 'key, value';
async function oldGetOrgSecret(organizationId: string | undefined, key: string): Promise<string | null> {
    if (!organizationId) return process.env[key] || null;
    try {
        const { data } = await supabase.from('settings').select(OLD_SECRET_SELECT).eq('organization_id', organizationId)
            .in('key', ['discordConfig', 'radioConfig', 'aiConfig', 'geminiKey', 'starCommsConfig']);
        const configs: Record<string, unknown> = {};
        (data as Array<{ key: string; value: unknown }> | null)?.forEach((item) => { configs[item.key] = item.value; });
        let secretValue: string | null = null;
        const field = OLD_FIELDS[key];
        if (field) secretValue = oldReadConfigField(field[0], configs[field[0]], field[1]);
        else if (key === 'GEMINI_API_KEY') {
            const rawKey = configs['geminiKey'];
            const dedicated = typeof rawKey === 'string' ? oldReadSecretValue(rawKey) : oldReadConfigField('geminiKey', rawKey, 'apiKey') || oldReadConfigField('geminiKey', rawKey, 'key');
            secretValue = dedicated || oldReadConfigField('aiConfig', configs['aiConfig'], 'apiKey');
        }
        if (secretValue) return key === 'DISCORD_BOT_TOKEN' ? oldTellGuard(organizationId, secretValue) : secretValue;
        if (key === 'DISCORD_CLIENT_ID' || key === 'DISCORD_CLIENT_SECRET' || key === 'DISCORD_BOT_TOKEN' || key === 'DISCORD_GUILD_ID') return null;
        if (key.startsWith('LIVEKIT_') || key.startsWith('GEMINI_') || key.startsWith('STARCOMMS_')) return null;
        return process.env[key] || null;
    } catch { return null; }
}
async function oldReadBotSecrets(organizationId: string) {
    const { data, error } = await supabase.from('settings').select('key, value').eq('organization_id', organizationId).in('key', ['discordConfig']);
    if (error) throw new Error(`readBotSecrets: ${error.code ?? 'read failed'}`);
    const blob = (data as Array<{ key: string; value: unknown }> | null)?.find((row) => row.key === 'discordConfig')?.value;
    return { botToken: oldTellGuard(organizationId, oldReadConfigField('discordConfig', blob, 'botToken')), guildId: oldReadConfigField('discordConfig', blob, 'guildId') };
}
async function oldLogChannelOf(organizationId: string): Promise<string | null> {
    const { data, error } = await supabase.from('settings').select('value').eq('organization_id', organizationId).eq('key', 'discordConfig').maybeSingle();
    if (error) throw new Error(`logChannelOf: ${error.code ?? 'read failed'}`);
    const id = ((data as { value?: unknown } | null)?.value as { commsLogChannelId?: unknown } | null)?.commsLogChannelId;
    return typeof id === 'string' && SNOWFLAKE.test(id) ? id : null;
}
async function oldReadOpCategory(organizationId: string): Promise<string | null> {
    const { data, error } = await supabase.from('settings').select('value').eq('organization_id', organizationId).eq('key', 'discordConfig').maybeSingle();
    if (error) throw new Error(`readOpCategory: ${error.code ?? 'read failed'}`);
    const id = ((data as { value?: unknown } | null)?.value as { opChannelCategoryId?: unknown } | null)?.opChannelCategoryId;
    return typeof id === 'string' && SNOWFLAKE.test(id) ? id : null;
}
async function oldGetDefaultAnnounceChannelId(organizationId: string): Promise<string | null> {
    try {
        const { data } = await supabase.from('settings').select('value').eq('organization_id', organizationId).eq('key', 'discordConfig').maybeSingle();
        const cfg = (data as { value?: unknown } | null)?.value as { defaultOperationAnnounceChannelId?: string } | undefined;
        return cfg?.defaultOperationAnnounceChannelId || null;
    } catch { return null; }
}
async function oldReadNoticeChannel(organizationId: string, category: string) {
    const route = noticeRouteFor(category);
    if (!route || route.configKey === null) return { read: true, channelId: null, hasBot: false };
    const { data, error } = await supabase.from('settings').select('value').eq('organization_id', organizationId).eq('key', 'discordConfig').maybeSingle();
    if (error) return { read: false };
    const value = (data as { value?: unknown } | null)?.value;
    const config = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    const raw = config[route.configKey];
    const id = typeof raw === 'string' ? raw.trim() : '';
    const botToken = config.botToken;
    return { read: true, channelId: DISCORD_SNOWFLAKE_RE.test(id) ? id : null, hasBot: typeof botToken === 'string' && botToken.trim() !== '' };
}
async function oldReadOrgHasBot(organizationId: string): Promise<boolean | null> {
    const read = await supabase.from('settings').select('value').eq('organization_id', organizationId).eq('key', 'discordConfig').maybeSingle();
    if (read.error) return null;
    const value = (read.data as { value?: unknown } | null)?.value;
    const botToken = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>).botToken : undefined;
    return typeof botToken === 'string' && botToken.trim() !== '';
}
/** notifyDiscordNewRequest's settings read and what it took off it (api/actions/requests.ts). */
async function oldNewRequestPostSettings(organizationId: string) {
    const { data: settingsData } = await supabase.from('settings').select('key, value').eq('organization_id', organizationId).in('key', ['discordConfig', 'brandingConfig']);
    const settings = ((settingsData ?? []) as Array<{ key: string; value: unknown }>).reduce<Record<string, unknown>>((acc, curr) => ({ ...acc, [curr.key]: curr.value }), {});
    const discordConfig = settings.discordConfig as { newRequestChannelId?: string } | undefined;
    const branding = (settings.brandingConfig as { name?: string; iconUrl?: string } | undefined) || { name: 'Organization', iconUrl: '' };
    return { globalChannelId: discordConfig?.newRequestChannelId, branding };
}
/** postBulletinToDiscord's settings read and what it took off it (lib/db/intelNotices.ts). */
async function oldBulletinPostSettings(organizationId: string) {
    const { data, error } = await supabase.from('settings').select('key, value').eq('organization_id', organizationId)
        .in('key', ['discordConfig', 'brandingConfig']).order('key', { ascending: true }).limit(2);
    if (error) throw error;
    const settings: Record<string, { intelChannelId?: string; name?: string; iconUrl?: string } | undefined> = {};
    for (const row of (data ?? []) as Array<{ key: string; value: unknown }>) settings[row.key] = row.value as never;
    return settings;
}
async function oldReadDutySettings(organizationId: string) {
    const { data, error } = await supabase.from('settings').select('value').eq('organization_id', organizationId).eq('key', 'brandingConfig').maybeSingle();
    if (error && error.code !== '42P01') throw new Error('Failed to get settings');
    return dutySettingsOf((data as { value?: unknown } | null)?.value);
}
async function oldReadWeekDutyMode(organizationId: string) {
    const rows = weekDutyRows<{ value?: unknown }>(await supabase.from('settings').select('key, value')
        .eq('organization_id', organizationId).eq('key', 'brandingConfig').order('key', { ascending: true }).limit(1), 'the duty mode');
    const value = rows[0]?.value;
    return dutyModeOf(value !== null && typeof value === 'object' ? value as { dutyMode?: unknown } : null);
}

/** sw.ts's own read of the three keys, and what it built of it. */
const oldSwSettings = async (orgId: string | undefined) => {
    let query = supabase.from('settings').select('key, value').in('key', ['brandingConfig', 'openGraphConfig', 'themeConfig']);
    query = orgId ? query.eq('organization_id', orgId) : query.is('organization_id', null);
    const { data } = await query;
    return ((data || []) as Array<{ key: string; value: unknown }>).reduce((acc: Record<string, unknown>, curr) => { acc[curr.key] = curr.value; return acc; }, {});
};

// ── The views each answer is compared through ───────────────────────────────────────────────────────────────────────────

/** What a post does with the request post's settings: the channel it posts to, and the footer it signs with. */
const newRequestView = (s: { globalChannelId?: unknown; branding: { name?: unknown; iconUrl?: unknown } }) => {
    const icon = s.branding.iconUrl;
    let iconUrl: unknown;
    try { iconUrl = icon && (icon as string).startsWith('http') ? icon : undefined; } catch { iconUrl = 'threw'; }
    return { channel: s.globalChannelId || null, footer: `${s.branding.name || 'Organization'} Ops Terminal`, iconUrl };
};
const bulletinView = (s: { discordConfig?: { intelChannelId?: unknown }; brandingConfig?: { name?: unknown; iconUrl?: unknown } }) => {
    const icon = s.brandingConfig?.iconUrl;
    let iconUrl: unknown;
    try { iconUrl = icon && (icon as string).startsWith('http') ? icon : undefined; } catch { iconUrl = 'threw'; }
    return { channel: s.discordConfig?.intelChannelId || null, footer: `${s.brandingConfig?.name || 'Organisation'} Intelligence`, iconUrl };
};
const view = <T, V>(a: { ok: T } | { threw: string }, f: (t: T) => V) => ('ok' in a ? { ok: f(a.ok) } : a);

const SECRET_KEYS = [...Object.keys(OLD_FIELDS), 'GEMINI_API_KEY'];

beforeEach(() => seed());

describe('the answers are the base code\'s, for every shape a row can hold', () => {
    for (const [name, rows] of VARIANTS) {
        it(name, async () => {
            // One set of rows (each ciphertext drawn once), seeded afresh for each side.
            const fixed = rows();
            const both = async <T>(oldRead: () => Promise<T>, newRead: () => Promise<T>) => {
                seed(structuredClone(fixed));
                const was = await answerOf(oldRead);
                const guardedWas = [...h.guarded];
                seed(structuredClone(fixed));
                const now = await answerOf(newRead);
                return { was, now, guardedWas, guardedNow: [...h.guarded] };
            };
            for (const key of SECRET_KEYS) {
                const r = await both(() => oldGetOrgSecret(ORG, key), () => secrets.getOrgSecret(ORG, key));
                expect(r.now, key).toEqual(r.was);
                // The bot token is still told to the Discord REST guard as the org's, every time it resolves.
                expect(r.guardedNow, key).toEqual(r.guardedWas);
            }
            for (const pair of [['LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET', 'LIVEKIT_URL'], ['DISCORD_BOT_TOKEN', 'DISCORD_GUILD_ID'], ['DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET'], ['STARCOMMS_API_KEY', 'STARCOMMS_BASE_URL']]) {
                const r = await both(async () => Object.fromEntries(await Promise.all(pair.map(async (k) => [k, await oldGetOrgSecret(ORG, k)]))), () => secrets.getOrgSecrets(ORG, pair));
                expect(r.now, pair.join()).toEqual(r.was);
                expect(r.guardedNow, pair.join()).toEqual(r.guardedWas);
            }
            const bot = await both(() => oldReadBotSecrets(ORG), () => secrets.readBotSecrets(ORG));
            expect(bot.now).toEqual(bot.was);
            expect(bot.guardedNow).toEqual(bot.guardedWas);
            for (const [what, o, n] of [
                ['logChannelOf', () => oldLogChannelOf(ORG), () => logChannelOf(ORG)],
                ['readOpCategory', () => oldReadOpCategory(ORG), () => readOpCategory(ORG)],
                ['getDefaultAnnounceChannelId', () => oldGetDefaultAnnounceChannelId(ORG), () => getDefaultAnnounceChannelId(ORG)],
                ['readOrgHasBot', () => oldReadOrgHasBot(ORG), () => readOrgHasBot(ORG)],
                ['readDutySettings', () => oldReadDutySettings(ORG), () => readDutySettings(ORG)],
                ['readWeekDutyMode', () => oldReadWeekDutyMode(ORG), () => readWeekDutyMode(ORG)],
            ] as Array<[string, () => Promise<unknown>, () => Promise<unknown>]>) {
                const r = await both(o, n);
                expect(r.now, what).toEqual(r.was);
            }
            for (const category of [...NOTICE_ROUTES.map((r) => r.category as string), 'nonexistent']) {
                const r = await both(() => oldReadNoticeChannel(ORG, category), () => readNoticeChannel(ORG, category));
                expect(r.now, category).toEqual(r.was);
            }
            const req = await both(() => oldNewRequestPostSettings(ORG), () => readNewRequestPostSettings(ORG));
            expect(view(req.now, newRequestView)).toEqual(view(req.was, newRequestView));
            const bul = await both<Parameters<typeof bulletinView>[0]>(() => oldBulletinPostSettings(ORG), () => readBulletinPostSettings(ORG));
            expect(view(bul.now, bulletinView)).toEqual(view(bul.was, bulletinView));
        });
    }

    it('a read that fails is answered as it was: null, could not read, the same refusal', async () => {
        const failing = async <T>(read: () => Promise<T>, code = 'XX000') => { seed(); h.fake.failOn('settings', 1, code); return answerOf(read); };
        for (const key of SECRET_KEYS) expect(await failing(() => secrets.getOrgSecret(ORG, key)), key).toEqual(await failing(() => oldGetOrgSecret(ORG, key)));
        expect(await failing(() => secrets.getOrgSecrets(ORG, ['LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET', 'LIVEKIT_URL']))).toEqual({ ok: { LIVEKIT_API_KEY: null, LIVEKIT_API_SECRET: null, LIVEKIT_URL: null } });
        expect(await failing(() => secrets.readBotSecrets(ORG))).toEqual(await failing(() => oldReadBotSecrets(ORG)));
        expect(await failing(() => logChannelOf(ORG))).toEqual(await failing(() => oldLogChannelOf(ORG)));
        expect(await failing(() => readOpCategory(ORG))).toEqual(await failing(() => oldReadOpCategory(ORG)));
        expect(await failing(() => getDefaultAnnounceChannelId(ORG))).toEqual(await failing(() => oldGetDefaultAnnounceChannelId(ORG)));
        expect(await failing(() => readOrgHasBot(ORG))).toEqual(await failing(() => oldReadOrgHasBot(ORG)));
        expect(await failing(() => readNoticeChannel(ORG, 'work'))).toEqual(await failing(() => oldReadNoticeChannel(ORG, 'work')));
        expect(view(await failing(() => readNewRequestPostSettings(ORG)), newRequestView)).toEqual(view(await failing(() => oldNewRequestPostSettings(ORG)), newRequestView));
        expect((await failing(() => readBulletinPostSettings(ORG)) as { threw: string }).threw).toBeTruthy();
        expect(await failing(() => readWeekDutyMode(ORG))).toEqual(await failing(() => oldReadWeekDutyMode(ORG)));
        // The duty settings: a failed read refuses; no settings table (42P01) is the defaults, as before.
        expect('threw' in (await failing(() => readDutySettings(ORG)))).toBe(true);
        expect(await failing(() => readDutySettings(ORG), '42P01')).toEqual(await failing(() => oldReadDutySettings(ORG), '42P01'));
        expect(await failing(() => readDutySettings(ORG), '42P01')).toEqual({ ok: { mode: 'availability', timeoutMinutes: 30 } });
    });

    it('a key in the server settings is used whatever the database holds, with no organisation named too', async () => {
        const env = { DISCORD_BOT_TOKEN: 'ENV-BOT', LIVEKIT_API_KEY: 'ENV-LK', STARCOMMS_API_KEY: 'ENV-SC', GEMINI_API_KEY: 'ENV-GEM' };
        Object.assign(process.env, env);
        try {
            for (const key of Object.keys(env)) {
                expect(await secrets.getOrgSecret(undefined, key)).toBe(env[key as keyof typeof env]);
                seed([]);
                expect(await secrets.getOrgSecret(ORG, key), key).toBe(env[key as keyof typeof env]);
            }
            expect(await secrets.getOrgSecrets(undefined, ['DISCORD_BOT_TOKEN', 'LIVEKIT_API_KEY'])).toEqual({ DISCORD_BOT_TOKEN: 'ENV-BOT', LIVEKIT_API_KEY: 'ENV-LK' });
        } finally {
            for (const key of Object.keys(env)) delete process.env[key];
        }
    });

    it('the member settings blob is getAllSettings\' for every member answer, and the boot\'s keys are too', async () => {
        for (const [name, rows] of VARIANTS) {
            const fixed = rows();
            seed(structuredClone(fixed));
            const all = await system.getAllSettings(ORG, { decryptSecrets: false });
            const member = await system.getMemberSettings(ORG);
            const boot = await system.getBootSettings(ORG);
            // What the answers keep (memberSettingsOf), and what the duty board and the wiki home read off the blob; brandingConfig
            // without the terms' text and with their mark, as the database's field and the server's own cut answer it. (The
            // reader's own default, with no row, is no row's value: it stands as getAllSettings fills it.)
            const stored = fixed.some((r) => r.key === 'brandingConfig');
            const cut = (blob: typeof all) => (stored ? { ...blob, brandingConfig: memberValueOf({ key: 'brandingConfig', value: blob.brandingConfig }) } : blob);
            expect(memberSettingsOf(member), name).toEqual(memberSettingsOf(cut(all)));
            expect(member.brandingConfig, name).toEqual(cut(all).brandingConfig);
            if (stored) expect(system.brandingWithoutTerms(all.brandingConfig), name).toEqual(cut(all).brandingConfig);
            expect(member.wikiHomeConfig, name).toEqual(all.wikiHomeConfig);
            for (const key of ['themeConfig', 'discordConfig'] as const) expect(boot[key], `${name}: ${key}`).toEqual(all[key]);
            expect(boot.brandingConfig, name).toEqual(cut(all).brandingConfig);
            // It reads the stored value and the server leaves the terms behind itself; for the next hour the plain read alone.
            seed(structuredClone(fixed));
            h.fake.failOn('settings', 1, '42703');
            let mark = h.fake.calls.length;
            expect(await system.getMemberSettings(ORG), name).toEqual(member);
            expect(h.fake.calls.slice(mark).map((c) => c.select), name).toEqual(['key, value:settings_member_value', 'key, value']);
            mark = h.fake.calls.length;
            expect(await system.getBootSettings(ORG), name).toEqual(boot);
            expect(h.fake.calls.slice(mark).map((c) => c.select), name).toEqual(['key, value']);
        }
        // The platform's own rows (no org), as the landing and the portal boots read them.
        seed();
        const all = await system.getAllSettings(undefined, { decryptSecrets: false });
        const boot = await system.getBootSettings(undefined);
        for (const key of ['themeConfig', 'discordConfig'] as const) expect(boot[key]).toEqual(all[key]);
        expect(boot.brandingConfig).toEqual(memberValueOf({ key: 'brandingConfig', value: all.brandingConfig }));
        // No settings table (42P01): the same defaults; any other failure throws, as before.
        seed();
        h.fake.failOn('settings', 1, '42P01');
        const fallback = await system.getMemberSettings(ORG);
        seed();
        h.fake.failOn('settings', 1, '42P01');
        expect(fallback).toEqual(await system.getAllSettings(ORG, { decryptSecrets: false }));
        seed();
        h.fake.failOn('settings', 1);
        await expect(system.getMemberSettings(ORG)).rejects.toThrow('Failed to get settings');
    });

    it('the member settings read never names a server-only key, and gets none back', async () => {
        for (const key of SERVER_ONLY_SETTING_KEYS) expect(MEMBER_VISIBLE_SETTING_KEYS).not.toContain(key);
        // This edition's own beside the rest.
        const own: Row[] = ['allianceSelfProfile', 'allianceSyncConfig', 'schema_version', 'upgraded_from', 'upgrade_notes', 'first_start', 'licence_accepted', 'upgrade_notes_seen', 'open_secret_motions', 'allianceLocalPairingCode', 'uexKey', 'myrsiLinkKey', 'myrsiLink', 'imported_org'].map((key) => ({ organization_id: ORG, key, value: { kept: key } }));
        for (const read of [() => system.getMemberSettings(ORG), () => system.getBootSettings(ORG)]) {
            seed([...orgRows(ORG), ...own]);
            const mark = h.fake.calls.length;
            const blob = await read() as unknown as Record<string, unknown>;
            const calls = h.fake.calls.slice(mark);
            expect(calls).toHaveLength(1);
            const named = calls[0].filters.find((f) => f[0] === 'in' && f[1] === 'key')?.[2] as string[] | undefined;
            expect(named, 'the read names its keys').toBeDefined();
            for (const key of named!) expect(MEMBER_VISIBLE_SETTING_KEYS, key).toContain(key);
            const stored = Object.fromEntries([...orgRows(ORG), ...own].map((r) => [r.key, r.value]));
            for (const key of SERVER_ONLY_SETTING_KEYS) {
                expect(named, key).not.toContain(key);
                // Never the stored value: absent, or (systemConfig) the reader's own default, as getAllSettings fills it.
                expect(blob[key], key).not.toEqual(stored[key]);
                expect(blob[key] === undefined || (key === 'systemConfig' && JSON.stringify(blob[key]) === '{"appUrl":""}'), key).toBe(true);
            }
            for (const row of calls[0].rows ?? []) expect(SERVER_ONLY_SETTING_KEYS).not.toContain(row.key);
        }
    });

    it('sw.js reads the document\'s settings: held per org, the same blob, the platform\'s never held', async () => {
        for (const org of [ORG, undefined]) {
            seed();
            const was = await oldSwSettings(org);
            seed();
            expect(await readDocumentSettings(org)).toEqual(was);
        }
        seed();
        await readDocumentSettings(ORG);
        const mark = h.fake.calls.length;
        await readDocumentSettings(ORG);
        expect(h.fake.calls.length - mark, 'the worker after its document reads nothing').toBe(0);
        await readDocumentSettings(undefined);
        await readDocumentSettings(undefined);
        expect(h.fake.calls.length - mark, 'the platform\'s rows are read each time').toBe(2);
    });
});

// ── The bytes ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
//
// M ("was") for each line was measured by running the base code's own reader over these same rows at perf-w6/meter (da1b89b,
// the base code e95f90d plus the meter), each line's call site as the base code makes it: getOrgSecret per key (the mint three
// times), logChannelOf's and the others' whole-value reads, getAllSettings(org, { decryptSecrets: false }) for the member and boot
// reads, and the document's read followed by sw.ts's own read. The `old*` copies above read exactly those bytes here too.


/** Each line: the base code's call site and this code's, over the seeded org. */
const LINES: Array<[string, () => Promise<unknown>, () => Promise<unknown>]> = [
    ['one secret (the bot token)', () => oldGetOrgSecret(ORG, 'DISCORD_BOT_TOKEN'), () => secrets.getOrgSecret(ORG, 'DISCORD_BOT_TOKEN')],
    ['a LiveKit mint\'s three secrets', async () => { for (const k of ['LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET', 'LIVEKIT_URL']) await oldGetOrgSecret(ORG, k); },
        () => secrets.getOrgSecrets(ORG, ['LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET', 'LIVEKIT_URL'])],
    ['a bot\'s token and guild', async () => { await oldGetOrgSecret(ORG, 'DISCORD_BOT_TOKEN'); await oldGetOrgSecret(ORG, 'DISCORD_GUILD_ID'); },
        () => secrets.getOrgSecrets(ORG, ['DISCORD_BOT_TOKEN', 'DISCORD_GUILD_ID'])],
    ['the bot panel\'s read (readBotSecrets)', () => oldReadBotSecrets(ORG), () => secrets.readBotSecrets(ORG)],
    ['the comms log mirror\'s minute (its channel, then the token)', async () => { await oldLogChannelOf(ORG); await oldGetOrgSecret(ORG, 'DISCORD_BOT_TOKEN'); },
        async () => { await logChannelOf(ORG); await secrets.getOrgSecret(ORG, 'DISCORD_BOT_TOKEN'); }],
    ['the duty settings', () => oldReadDutySettings(ORG), () => readDutySettings(ORG)],
    ['the week\'s duty mode', () => oldReadWeekDutyMode(ORG), () => readWeekDutyMode(ORG)],
    ['the op channel category', () => oldReadOpCategory(ORG), () => readOpCategory(ORG)],
    ['the start notice\'s default channel', () => oldGetDefaultAnnounceChannelId(ORG), () => getDefaultAnnounceChannelId(ORG)],
    ['a notice room\'s channel', () => oldReadNoticeChannel(ORG, 'work'), () => readNoticeChannel(ORG, 'work')],
    ['whether the org has a bot', () => oldReadOrgHasBot(ORG), () => readOrgHasBot(ORG)],
    ['the new request post', () => oldNewRequestPostSettings(ORG), () => readNewRequestPostSettings(ORG)],
    ['the bulletin post', () => oldBulletinPostSettings(ORG), () => readBulletinPostSettings(ORG)],
    ['a member\'s settings (the boot, main, subset=settings)', () => system.getAllSettings(ORG, { decryptSecrets: false }), () => system.getMemberSettings(ORG)],
    ['a signed-out boot\'s settings', () => system.getAllSettings(ORG, { decryptSecrets: false }), () => system.getBootSettings(ORG)],
    ['a page load: the document, then its sw.js', async () => { await readDocumentSettings(ORG); await oldSwSettings(ORG); },
        async () => { await readDocumentSettings(ORG); await readDocumentSettings(ORG); }],
];

// "was" for each line was measured by running the base code's own call site over these same rows at perf-w6/meter (da1b89b: the
// base code e95f90d plus the meter): getOrgSecret per key, readBotSecrets, readDutySettings, readWeekDutyMode, readOrgHasBot and
// getAllSettings as exported there; logChannelOf, readOpCategory, getDefaultAnnounceChannelId, readNoticeChannel and the two posts'
// reads (private there) as the `old*` copies above, which are their code verbatim; the document's read, then sw.ts's own. Each
// figure is JSON body bytes (statements in brackets); the same rows, so the same figure every run.
const FROZEN: Record<string, { was: [number, number]; now: [number, number] }> = {
    'one secret (the bot token)': { was: [1683, 1], now: [167, 1] },
    'a LiveKit mint\'s three secrets': { was: [5049, 3], now: [254, 1] },
    'a bot\'s token and guild': { was: [3366, 2], now: [198, 1] },
    'the bot panel\'s read (readBotSecrets)': { was: [974, 1], now: [198, 1] },
    'the comms log mirror\'s minute (its channel, then the token)': { was: [2635, 2], now: [201, 2] },
    'the duty settings': { was: [6755, 1], now: [48, 1] },
    'the week\'s duty mode': { was: [6778, 1], now: [47, 1] },
    'the op channel category': { was: [952, 1], now: [35, 1] },
    'the start notice\'s default channel': { was: [952, 1], now: [34, 1] },
    'a notice room\'s channel': { was: [952, 1], now: [198, 1] },
    'whether the org has a bot': { was: [952, 1], now: [167, 1] },
    'the new request post': { was: [7751, 1], now: [222, 1] },
    'the bulletin post': { was: [7751, 1], now: [212, 1] },
    // At e28651d these two read [10507, 1] and [7833, 1] (the pin below).
    'a member\'s settings (the boot, main, subset=settings)': { was: [11238, 1], now: [4317, 1] },
    'a signed-out boot\'s settings': { was: [11238, 1], now: [1694, 1] },
    'a page load: the document, then its sw.js': { was: [14142, 2], now: [7071, 1] },
};

describe('The terms leave the member\'s settings read and the signed-out boot', () => {
    // "was" is e28651d's own figure over these rows (this file's frozen `now` there), each read one statement then as now.
    it('a member\'s settings: 4,317 bytes, was 10,507; one statement, was one. The boot: 1,694 bytes, was 7,833; one, was one', async () => {
        expect(await measure(() => system.getMemberSettings(ORG))).toEqual({ bytes: 4317, statements: 1 });
        expect(await measure(() => system.getBootSettings(ORG))).toEqual({ bytes: 1694, statements: 1 });
    });

    it('the terms are read on their own: one statement, the text alone', async () => {
        seed();
        const mark = h.fake.calls.length;
        expect(await system.readTermsOfService(ORG)).toBe(TERMS);
        const calls = h.fake.calls.slice(mark);
        expect(calls.map((c) => c.select)).toEqual(['terms:value->termsOfService']);
        expect(calls[0].filters).toEqual(expect.arrayContaining([['eq', 'organization_id', ORG], ['eq', 'key', 'brandingConfig']]));
        expect(Object.keys((calls[0].rows ?? [])[0] ?? {})).toEqual(['terms']);
        // None written: no row, or a value that is no text.
        seed(withValue('brandingConfig', undefined));
        expect(await system.readTermsOfService(ORG)).toBe('');
        seed(withBranding({ termsOfService: { not: 'text' } }));
        expect(await system.readTermsOfService(ORG)).toBe('');
        // A failed read throws (the route answers 500), never an empty text.
        seed();
        h.fake.failOn('settings', 1);
        await expect(system.readTermsOfService(ORG)).rejects.toThrow('Failed to read the terms of service');
        await expect(system.readTermsOfService('')).rejects.toThrow('organizationId is required');
    });
});

describe('who keeps the terms in their settings read (no statement for them outside Help)', () => {
    const holdRoles = (clientId: number) => cache.set(`system_roles:${ORG}`, { client: { id: clientId } } as never, 60_000);

    it('a Client and a branding editor read the stored value, terms and all: 10,456 bytes, one statement, as at e28651d', async () => {
        seed();
        const mark = h.fake.calls.length;
        const kept = await system.getMemberSettings(ORG, { withTerms: true });
        expect(h.fake.calls.slice(mark).map((c) => c.select)).toEqual(['key, value']);
        expect((kept.brandingConfig as { termsOfService?: string }).termsOfService).toBe(TERMS);
        expect(await measure(() => system.getMemberSettings(ORG, { withTerms: true }))).toEqual({ bytes: 10456, statements: 1 });
        expect(await measure(() => system.getMemberSettings(ORG, { withTerms: false }))).toEqual({ bytes: 4317, statements: 1 });
    });

    it('decided without a read: the editor by permission, the Client by the role id the cache holds, the text kept while it holds none', () => {
        seed();
        const mark = h.fake.calls.length;
        expect(system.termsRideWithSettings(ORG, { roleId: 3, permissions: ['admin:config:branding'] })).toBe(true);
        // The roles not held: the text rides (bytes only), never a Client without its terms.
        expect(system.termsRideWithSettings(ORG, { roleId: 3, permissions: [] })).toBe(true);
        holdRoles(9);
        expect(system.termsRideWithSettings(ORG, { roleId: 9, permissions: [] })).toBe(true);
        expect(system.termsRideWithSettings(ORG, { roleId: 3, permissions: ['request:create'] })).toBe(false);
        expect(system.termsRideWithSettings(undefined, { roleId: 9, permissions: [] })).toBe(false);
        expect(system.termsRideWithSettings(ORG, null)).toBe(false);
        expect(h.fake.calls.length).toBe(mark);
    });

    it('the boot and main: where the cache cannot tell, the strip context\'s role id decides; the editor waits for nothing', async () => {
        seed();
        const never = new Promise<number | null>(() => {});
        expect(await system.termsRideWithSettingsBeside(ORG, { roleId: 3, permissions: ['admin:config:branding'] }, never)).toBe(true);
        expect(await system.termsRideWithSettingsBeside(ORG, { roleId: 3, permissions: [] }, Promise.resolve(9))).toBe(false);
        expect(await system.termsRideWithSettingsBeside(ORG, { roleId: 9, permissions: [] }, Promise.resolve(9))).toBe(true);
        // A Client role that cannot be placed: the text rides (bytes only).
        expect(await system.termsRideWithSettingsBeside(ORG, { roleId: 3, permissions: [] }, Promise.resolve(null))).toBe(true);
        // The cache holds the roles: no wait on the strip context.
        holdRoles(9);
        expect(await system.termsRideWithSettingsBeside(ORG, { roleId: 3, permissions: [] }, never)).toBe(false);
    });

    it('getMemberSettings decides by the viewer it is given: a Client the stored value, a member the field, none named the field', async () => {
        const selectOf = async (opts?: Parameters<typeof system.getMemberSettings>[1]) => {
            seed();
            const mark = h.fake.calls.length;
            await system.getMemberSettings(ORG, opts);
            return h.fake.calls.slice(mark).map((c) => c.select);
        };
        expect(await selectOf({ viewer: { roleId: 9, permissions: [] }, clientRoleId: Promise.resolve(9) })).toEqual(['key, value']);
        expect(await selectOf({ viewer: { roleId: 3, permissions: [] }, clientRoleId: Promise.resolve(9) })).toEqual(['key, value:settings_member_value']);
        expect(await selectOf({ viewer: { roleId: 3, permissions: ['admin:config:branding'] } })).toEqual(['key, value']);
        expect(await selectOf()).toEqual(['key, value:settings_member_value']);
    });
});

describe('the bytes the database sends back: reads N, was M', () => {
    for (const [what, oldRead, newRead] of LINES) {
        it(what, async () => {
            const was = await measure(oldRead);
            const now = await measure(newRead);
            expect({ was: [was.bytes, was.statements], now: [now.bytes, now.statements] }).toEqual(FROZEN[what]);
        });
    }
});
