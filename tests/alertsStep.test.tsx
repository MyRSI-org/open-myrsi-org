import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

/**
 * First-time setup, step 4 — where alerts land
 * (components/views/onboarding/setup/AlertsStep.tsx). Pins.
 *   - the bot strip keys on the CHANNEL LIST answering (`error === null`), read once with
 *     `forceRefresh: true`, and says `BOT IN “…” · n CHANNELS VISIBLE` counting postable types only;
 *   - the rows are `ALERT_ROUTES` in registry order, each with the registry's name and description;
 *     five pickers named `{name} channel`, the appeal row locked (in-app only, no picker);
 *   - a row shows its CURRENT destination including the inherited fallback (craft → request), the
 *     honest in-app sentence while empty, the EAM caveat, and an `unknown · id` option for a stored
 *     id the bot cannot see;
 *   - SAVE posts EXACTLY the five channel keys — picks plus the server's value echoed for the rest —
 *     never the ping-role keys, then continues; an untouched step continues without a write;
 *   - the three other strip states: not configured (banner, rows in words), the list not coming
 *     back (banner + a channel-ID input per row + Try again), and a viewer without the Discord
 *     permission (no read, no picker, CONTINUE).
 */

const h = vi.hoisted(() => ({
    discordConfig: {} as Record<string, string | undefined>,
    perms: ['admin:config:discord'] as string[],
    channelsReply: null as unknown,
    channelsError: null as Error | null,
    rpcAction: vi.fn(async (_action: string, _payload?: unknown): Promise<unknown> => {
        if (h.channelsError) throw h.channelsError;
        return h.channelsReply;
    }),
    updateDiscordConfig: vi.fn(async (_config: unknown) => {}),
}));

vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ discordConfig: h.discordConfig, updateDiscordConfig: h.updateDiscordConfig }),
}));
vi.mock('../contexts/DataCoreContext', () => ({
    useDataCore: () => ({ rpcAction: h.rpcAction }),
}));
vi.mock('../contexts/SessionContext', () => ({
    useSession: () => ({ hasPermission: (p: string) => h.perms.includes(p) }),
}));

const AlertsStep = (await import('../components/views/onboarding/setup/AlertsStep')).default;
const { ALERT_ROUTES, ALERT_ROUTE_CONFIG_KEYS, MODULE_ALERT_ROUTES, NOTICE_ROUTES, NOTICE_ROUTE_CONFIG_KEYS } = await import('../lib/alertRoutes');
const { ALERTS_COPY } = await import('../components/views/onboarding/setup/alertsCopy');
// The server's OWN sentinel (the const lib/discord.ts answers with) — never a client copy of the
// sentence, which is how two literals drifted green.
const { DISCORD_BOT_NOT_CONFIGURED_MESSAGE } = await import('../lib/discordConfigKeys');

const DISPATCH = '111111111111111111';
const OPS = '222222222222222222';
const INTEL = '333333333333333333';
const VOICE = '444444444444444444';
const UNKNOWN = '999999999999999999';

const CONNECTED = {
    channels: [
        { id: DISPATCH, name: 'dispatch', type: 0, parentId: null, position: 0 },
        { id: OPS, name: 'operations', type: 5, parentId: null, position: 1 },
        { id: INTEL, name: 'intel', type: 0, parentId: null, position: 2 },
        { id: VOICE, name: 'ops-voice', type: 2, parentId: null, position: 3 },
    ],
    error: null,
    guildId: 'g1',
    guildName: "Jim's Rescue",
};

const NOT_CONFIGURED = { channels: [], error: DISCORD_BOT_NOT_CONFIGURED_MESSAGE, guildId: null, guildName: null };
/** The dispatcher's answer for a caller whose org did not resolve — the SAME `error + guildId: null` shape, a different state. */
const ORG_NOT_RESOLVED = { channels: [], error: 'Organization not resolved.', guildId: null, guildName: null };

beforeEach(() => {
    h.discordConfig = {};
    h.perms = ['admin:config:discord'];
    h.channelsReply = CONNECTED;
    h.channelsError = null;
    h.rpcAction.mockClear();
    h.updateDiscordConfig.mockClear();
    h.updateDiscordConfig.mockImplementation(async () => {});
});

const step = (over: Partial<React.ComponentProps<typeof AlertsStep>> = {}) => {
    const onContinue = vi.fn();
    const onBack = vi.fn();
    const utils = render(<AlertsStep onBack={onBack} onContinue={onContinue} stepIndex={3} stepCount={6} {...over} />);
    return { ...utils, onContinue, onBack };
};

const botPanel = () => screen.getByTestId('alerts-bot-panel');
const rowOf = (id: string) => screen.getByTestId(`alert-route-${id}`);
const pickerOf = (name: string) => screen.getByRole('combobox', { name: `${name} channel` });
const routeByKey = (key: string) => {
    const route = ALERT_ROUTES.find((r) => r.configKey === key);
    if (!route) throw new Error(`no route owns ${key}`);
    return route;
};
const saveButton = () => screen.getByRole('button', { name: ALERTS_COPY.save });

describe('AlertsStep — the bot strip', () => {
    it('reads the channel list once with forceRefresh and, when it answers, says CONNECTED with the guild name and the postable count', async () => {
        step();
        expect(botPanel()).toHaveAttribute('data-state', 'loading');
        await waitFor(() => expect(botPanel()).toHaveAttribute('data-state', 'connected'));
        expect(h.rpcAction).toHaveBeenCalledTimes(1);
        expect(h.rpcAction).toHaveBeenCalledWith('discord:list_channels_admin', { forceRefresh: true });
        expect(screen.getByTestId('alerts-guild-name')).toHaveTextContent("Jim's Rescue");
        expect(within(botPanel()).getByText(ALERTS_COPY.connected)).toBeInTheDocument();
        // Four channels came back; the voice channel is not one the bot can post to.
        expect(screen.getByTestId('alerts-bot-line')).toHaveTextContent('BOT IN “Jim\'s Rescue” · 3 CHANNELS VISIBLE');
        expect(within(botPanel()).queryByRole('link')).toBeNull();
    });

    it('a missing guild name falls back to a generic title and an ellipsis in the mono line', async () => {
        h.channelsReply = { ...CONNECTED, guildName: null };
        step();
        await waitFor(() => expect(botPanel()).toHaveAttribute('data-state', 'connected'));
        expect(screen.getByTestId('alerts-guild-name')).toHaveTextContent(ALERTS_COPY.unnamedGuild);
        expect(screen.getByTestId('alerts-bot-line')).toHaveTextContent('BOT IN “…” · 3 CHANNELS VISIBLE');
    });

    it('draws the eyebrow from the rail position, the title as the card\'s h1 (one heading register per shell), and the lede', async () => {
        step();
        expect(screen.getByText('STEP 4 OF 6')).toBeInTheDocument();
        // h1, as the pre-session cards title (VerifyBits.CardTitle) — the shell draws no heading of its own.
        const title = screen.getByRole('heading', { level: 1 });
        expect(title).toHaveTextContent(ALERTS_COPY.title);
        expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
        expect(screen.getByRole('region', { name: ALERTS_COPY.title })).toHaveAttribute('aria-labelledby', title.id);
        expect(screen.getByText(ALERTS_COPY.lede)).toBeInTheDocument();
        expect(screen.getByText(ALERTS_COPY.foot)).toBeInTheDocument();
        await waitFor(() => expect(botPanel()).toHaveAttribute('data-state', 'connected'));
    });

    it('the bot glyph paints the FIXED on-discord ink on the Discord fill, never the ground-relative text-ink', async () => {
        step();
        await waitFor(() => expect(botPanel()).toHaveAttribute('data-state', 'connected'));
        const classes = screen.getByTestId('alerts-bot-glyph').className.split(/\s+/);
        expect(classes).toContain('bg-discord');
        expect(classes).toContain('text-on-discord');
        expect(classes).not.toContain('text-ink');
    });
});

describe('AlertsStep — the rows are the registry', () => {
    it('draws one row per module route (ALERT_ROUTES\' module group), in registry order, with the registry name and description', async () => {
        step();
        await waitFor(() => expect(botPanel()).toHaveAttribute('data-state', 'connected'));
        const rows = screen.getAllByTestId(/^alert-route-(request|op|eam|intel|craft|appeal|notice_[a-z_]+)$/);
        expect(rows.map((r) => r.getAttribute('data-testid'))).toEqual(MODULE_ALERT_ROUTES.map((r) => `alert-route-${r.id}`));
        for (const route of MODULE_ALERT_ROUTES) {
            const row = within(rowOf(route.id));
            expect(row.getByText(route.name)).toBeInTheDocument();
            expect(row.getByText(route.desc)).toBeInTheDocument();
        }
    });

    it('No notice row, and the save carries none of the notice keys even when the org has set them', async () => {
        expect(NOTICE_ROUTES.length).toBe(5);
        h.discordConfig = { newRequestChannelId: DISPATCH, noticeWorkChannelId: INTEL, noticeTradeChannelId: DISPATCH, clientId: 'app' };
        const { onContinue } = step();
        await waitFor(() => expect(botPanel()).toHaveAttribute('data-state', 'connected'));
        for (const route of NOTICE_ROUTES) {
            expect(screen.queryByTestId(`alert-route-${route.id}`), route.id).toBeNull();
            expect(screen.queryByText(route.desc), route.id).toBeNull();
        }
        expect(screen.getAllByRole('combobox')).toHaveLength(ALERT_ROUTE_CONFIG_KEYS.length);
        fireEvent.change(pickerOf('Intel bulletin'), { target: { value: INTEL } });
        fireEvent.click(saveButton());
        await waitFor(() => expect(onContinue).toHaveBeenCalledTimes(1));
        const sent = Object.keys(h.updateDiscordConfig.mock.calls[0][0] as object);
        for (const key of NOTICE_ROUTE_CONFIG_KEYS) expect(sent, key).not.toContain(key);
        expect(sent.sort()).toEqual([...ALERT_ROUTE_CONFIG_KEYS].sort());
    });

    it('five pickers named `{name} channel`, each opening with — Not set — and then only the postable channels as #name', async () => {
        step();
        await waitFor(() => expect(botPanel()).toHaveAttribute('data-state', 'connected'));
        const pickers = screen.getAllByRole('combobox');
        expect(pickers).toHaveLength(ALERT_ROUTE_CONFIG_KEYS.length);
        for (const key of ALERT_ROUTE_CONFIG_KEYS) {
            const picker = pickerOf(routeByKey(key).name);
            const labels = within(picker).getAllByRole('option').map((o) => o.textContent);
            expect(labels).toEqual([ALERTS_COPY.notSet, '#dispatch', '#operations', '#intel']);
            expect(picker).toHaveValue('');
        }
    });

    it('the appeal row is locked: an in-app-only chip, its in-app sentence, and no picker', async () => {
        step();
        await waitFor(() => expect(botPanel()).toHaveAttribute('data-state', 'connected'));
        const appeal = ALERT_ROUTES.find((r) => r.id === 'appeal');
        if (!appeal) throw new Error('registry lost the appeal row');
        const row = within(rowOf('appeal'));
        expect(row.getByTestId('alert-route-locked')).toHaveTextContent(ALERTS_COPY.inAppOnly);
        expect(row.getByTestId('alert-route-in-app')).toHaveTextContent(appeal.inApp);
        expect(row.queryByRole('combobox')).toBeNull();
        expect(row.queryByRole('textbox')).toBeNull();
        expect(screen.queryByRole('combobox', { name: 'Ban appeal submitted channel' })).toBeNull();
    });

    it('an EMPTY row says what still happens in the app; a routed row does not', async () => {
        h.discordConfig = { newRequestChannelId: DISPATCH };
        step();
        await waitFor(() => expect(botPanel()).toHaveAttribute('data-state', 'connected'));
        const op = ALERT_ROUTES.find((r) => r.id === 'op');
        if (!op) throw new Error('registry lost the op row');
        expect(within(rowOf('op')).getByTestId('alert-route-in-app')).toHaveTextContent(op.inApp);
        expect(within(rowOf('request')).queryByTestId('alert-route-in-app')).toBeNull();
        expect(rowOf('request')).toHaveAttribute('data-destination', DISPATCH);
        expect(pickerOf('New service request')).toHaveValue(DISPATCH);
    });

    it('the EAM row carries the registry note about the full message being published', async () => {
        step();
        await waitFor(() => expect(botPanel()).toHaveAttribute('data-state', 'connected'));
        const eam = ALERT_ROUTES.find((r) => r.id === 'eam');
        if (!eam?.note) throw new Error('registry lost the EAM note');
        expect(within(rowOf('eam')).getByTestId('alert-route-note')).toHaveTextContent(eam.note);
        expect(within(rowOf('intel')).queryByTestId('alert-route-note')).toBeNull();
    });

    it('the three sans sentences in a row — description, the EAM note, the in-app line — sit on the 12px prose floor', async () => {
        step();
        await waitFor(() => expect(botPanel()).toHaveAttribute('data-state', 'connected'));
        const eam = within(rowOf('eam'));
        const sentences = [eam.getByTestId('alert-route-desc'), eam.getByTestId('alert-route-note'), eam.getByTestId('alert-route-in-app')];
        for (const el of sentences) {
            const classes = el.className.split(/\s+/);
            expect(classes).toContain('text-[12px]');
            expect(classes.some((c) => /^text-\[1[01](?:\.\d+)?px\]$/.test(c))).toBe(false);
        }
    });

    it('the craft row reads "→ inherits #dispatch" while it is empty and the request channel is set — and drops it once picked', async () => {
        h.discordConfig = { newRequestChannelId: DISPATCH };
        step();
        await waitFor(() => expect(botPanel()).toHaveAttribute('data-state', 'connected'));
        const craft = within(rowOf('craft'));
        const inherits = craft.getByTestId('alert-route-inherits');
        expect(inherits).toHaveTextContent('→ inherits #dispatch');
        // LOWERCASE as briefed: a plain mono element, not a MonoLabel — the kit's `uppercase` would have
        // beaten a `normal-case` override in sheet order and rendered "→ INHERITS #DISPATCH".
        const inheritsClasses = inherits.className.split(/\s+/);
        expect(inheritsClasses).toContain('font-mono');
        expect(inheritsClasses).not.toContain('uppercase');
        expect(inheritsClasses).not.toContain('normal-case');
        expect(craft.queryByTestId('alert-route-in-app')).toBeNull();
        expect(rowOf('craft')).toHaveAttribute('data-destination', DISPATCH);
        expect(within(rowOf('request')).queryByTestId('alert-route-inherits')).toBeNull();
        fireEvent.change(pickerOf('Crafting request'), { target: { value: OPS } });
        expect(craft.queryByTestId('alert-route-inherits')).toBeNull();
        expect(rowOf('craft')).toHaveAttribute('data-destination', OPS);
    });

    it('picking the request channel in THIS session makes the craft row inherit it (the draft feeds the fallback)', async () => {
        step();
        await waitFor(() => expect(botPanel()).toHaveAttribute('data-state', 'connected'));
        expect(within(rowOf('craft')).queryByTestId('alert-route-inherits')).toBeNull();
        fireEvent.change(pickerOf('New service request'), { target: { value: INTEL } });
        expect(within(rowOf('craft')).getByTestId('alert-route-inherits')).toHaveTextContent('→ inherits #intel');
    });

    it('a stored id the bot cannot see stays selectable as `unknown · id` with the hint under it', async () => {
        h.discordConfig = { intelChannelId: UNKNOWN };
        step();
        await waitFor(() => expect(botPanel()).toHaveAttribute('data-state', 'connected'));
        const picker = pickerOf('Intel bulletin');
        expect(picker).toHaveValue(UNKNOWN);
        expect(within(picker).getByRole('option', { name: `unknown · ${UNKNOWN}` })).toBeInTheDocument();
        expect(within(rowOf('intel')).getByTestId('alert-route-unknown')).toHaveTextContent(ALERTS_COPY.unknownChannel);
        expect(within(rowOf('request')).queryByTestId('alert-route-unknown')).toBeNull();
    });
});

describe('AlertsStep — one card, one save', () => {
    it('SAVE posts exactly the five channel keys: the picks, the server value echoed for the rest, never a ping role — then continues', async () => {
        h.discordConfig = { newRequestChannelId: DISPATCH, eamPingRoleId: '555555555555555555', clientId: 'app' };
        const { onContinue } = step();
        await waitFor(() => expect(botPanel()).toHaveAttribute('data-state', 'connected'));
        fireEvent.change(pickerOf('Intel bulletin'), { target: { value: INTEL } });
        fireEvent.click(saveButton());
        await waitFor(() => expect(onContinue).toHaveBeenCalledTimes(1));
        expect(h.updateDiscordConfig).toHaveBeenCalledTimes(1);
        expect(h.updateDiscordConfig).toHaveBeenCalledWith({
            newRequestChannelId: DISPATCH,
            defaultOperationAnnounceChannelId: '',
            eamChannelId: '',
            intelChannelId: INTEL,
            craftingRequestChannelId: '',
        });
        expect(Object.keys(h.updateDiscordConfig.mock.calls[0][0] as object).sort()).toEqual([...ALERT_ROUTE_CONFIG_KEYS].sort());
    });

    it('the save lands BEFORE onContinue (per-card: the write, then the step turns)', async () => {
        const order: string[] = [];
        h.updateDiscordConfig.mockImplementation(async () => { order.push('write'); });
        const onContinue = vi.fn(() => { order.push('continue'); });
        render(<AlertsStep onContinue={onContinue} stepIndex={3} stepCount={6} />);
        await waitFor(() => expect(botPanel()).toHaveAttribute('data-state', 'connected'));
        fireEvent.change(pickerOf('Emergency message'), { target: { value: OPS } });
        fireEvent.click(saveButton());
        await waitFor(() => expect(onContinue).toHaveBeenCalledTimes(1));
        expect(order).toEqual(['write', 'continue']);
    });

    it('an untouched step continues WITHOUT a write', async () => {
        h.discordConfig = { newRequestChannelId: DISPATCH };
        const { onContinue } = step();
        await waitFor(() => expect(botPanel()).toHaveAttribute('data-state', 'connected'));
        fireEvent.click(saveButton());
        await waitFor(() => expect(onContinue).toHaveBeenCalledTimes(1));
        expect(h.updateDiscordConfig).not.toHaveBeenCalled();
    });

    it('a failed write shows the reason in a risk banner and does not continue', async () => {
        h.updateDiscordConfig.mockImplementation(async () => { throw new Error('Invalid Discord ID for intelChannelId'); });
        const { onContinue } = step();
        await waitFor(() => expect(botPanel()).toHaveAttribute('data-state', 'connected'));
        fireEvent.change(pickerOf('Intel bulletin'), { target: { value: INTEL } });
        fireEvent.click(saveButton());
        const banner = await screen.findByTestId('alerts-save-error');
        expect(banner).toHaveAttribute('role', 'alert');
        expect(banner).toHaveTextContent(ALERTS_COPY.saveFailed);
        expect(banner).toHaveTextContent('Invalid Discord ID for intelChannelId');
        expect(onContinue).not.toHaveBeenCalled();
    });

    it('BACK calls onBack and never writes; without onBack there is no BACK button', async () => {
        const { onBack, onContinue } = step();
        await waitFor(() => expect(botPanel()).toHaveAttribute('data-state', 'connected'));
        fireEvent.change(pickerOf('Intel bulletin'), { target: { value: INTEL } });
        fireEvent.click(screen.getByRole('button', { name: ALERTS_COPY.back }));
        expect(onBack).toHaveBeenCalledTimes(1);
        expect(onContinue).not.toHaveBeenCalled();
        expect(h.updateDiscordConfig).not.toHaveBeenCalled();
    });

    it('the first step of a shell has no BACK', async () => {
        step({ onBack: undefined });
        await waitFor(() => expect(botPanel()).toHaveAttribute('data-state', 'connected'));
        expect(screen.queryByRole('button', { name: ALERTS_COPY.back })).toBeNull();
    });
});

describe('AlertsStep — the other strip states', () => {
    it('NOT CONFIGURED: the warn banner names the portal and Admin › Discord; rows show only their current words', async () => {
        h.channelsReply = NOT_CONFIGURED;
        h.discordConfig = { newRequestChannelId: DISPATCH };
        const { onContinue } = step();
        await waitFor(() => expect(botPanel()).toHaveAttribute('data-state', 'not-configured'));
        expect(botPanel()).toHaveAttribute('role', 'alert');
        expect(botPanel()).toHaveTextContent(ALERTS_COPY.notConfiguredTitle);
        expect(botPanel()).toHaveTextContent(ALERTS_COPY.notConfiguredBody);
        expect(screen.queryAllByRole('combobox')).toHaveLength(0);
        expect(screen.queryAllByRole('textbox')).toHaveLength(0);
        expect(within(rowOf('request')).getByTestId('alert-route-word')).toHaveTextContent(`#${DISPATCH}`);
        expect(within(rowOf('intel')).getByTestId('alert-route-word')).toHaveTextContent(ALERTS_COPY.notSetWord);
        // Still a locked appeal row, and still one card that continues.
        expect(within(rowOf('appeal')).getByTestId('alert-route-locked')).toBeInTheDocument();
        fireEvent.click(saveButton());
        await waitFor(() => expect(onContinue).toHaveBeenCalledTimes(1));
        expect(h.updateDiscordConfig).not.toHaveBeenCalled();
    });

    it('LIST UNAVAILABLE (the read threw): the reason is shown, each row takes a channel ID, Try again re-reads, and a typed id saves', async () => {
        h.channelsError = new Error('Discord bot token is invalid or has expired.');
        const { onContinue } = step();
        await waitFor(() => expect(botPanel()).toHaveAttribute('data-state', 'unavailable'));
        expect(screen.getByTestId('alerts-unavailable-reason')).toHaveTextContent('Discord bot token is invalid or has expired.');
        expect(screen.queryAllByRole('combobox')).toHaveLength(0);
        const inputs = screen.getAllByRole('textbox');
        expect(inputs).toHaveLength(ALERT_ROUTE_CONFIG_KEYS.length);
        const eamInput = screen.getByRole('textbox', { name: 'Emergency message channel' });
        expect(eamInput).toHaveAttribute('inputmode', 'numeric');
        expect(eamInput).toHaveAttribute('autocomplete', 'off');

        // Try again re-reads; a good answer flips the strip and the rows to pickers.
        h.channelsError = null;
        fireEvent.click(screen.getByRole('button', { name: ALERTS_COPY.retry }));
        await waitFor(() => expect(botPanel()).toHaveAttribute('data-state', 'connected'));
        expect(h.rpcAction).toHaveBeenCalledTimes(2);
        expect(screen.getAllByRole('combobox')).toHaveLength(ALERT_ROUTE_CONFIG_KEYS.length);
        fireEvent.click(saveButton());
        await waitFor(() => expect(onContinue).toHaveBeenCalledTimes(1));
    });

    it('NOT CONFIGURED is keyed on the server\'s shared sentinel, not the `error + guildId: null` shape: "Organization not resolved." is LIST UNAVAILABLE', async () => {
        h.channelsReply = ORG_NOT_RESOLVED;
        step();
        await waitFor(() => expect(botPanel()).toHaveAttribute('data-state', 'unavailable'));
        expect(screen.getByTestId('alerts-unavailable-reason')).toHaveTextContent('Organization not resolved.');
        expect(screen.getByRole('button', { name: ALERTS_COPY.retry })).toBeInTheDocument();
        // The rows fall back to the snowflake inputs — the not-configured screen has none.
        expect(screen.getAllByRole('textbox')).toHaveLength(ALERT_ROUTE_CONFIG_KEYS.length);
        expect(botPanel()).not.toHaveTextContent(ALERTS_COPY.notConfiguredTitle);
    });

    it('the not-configured sentinel the step keys on IS lib/discordConfigKeys\' const — alertsCopy carries no copy of the sentence', async () => {
        const copy = await import('../components/views/onboarding/setup/alertsCopy');
        // No export of alertsCopy may re-type the server's sentence: the shared const is the parity.
        for (const [name, value] of Object.entries(copy)) {
            if (typeof value === 'string') expect(value, name).not.toBe(DISCORD_BOT_NOT_CONFIGURED_MESSAGE);
        }
        expect(Object.values(copy.ALERTS_COPY)).not.toContain(DISCORD_BOT_NOT_CONFIGURED_MESSAGE);
        expect(DISCORD_BOT_NOT_CONFIGURED_MESSAGE).toBe('Discord bot is not configured for this organization.');
    });

    it('LIST UNAVAILABLE (the server answered an error that is not "not configured"): a typed id is what gets saved', async () => {
        h.channelsReply = { channels: [], error: 'Discord bot lacks the View Channels permission.', guildId: 'g1', guildName: null };
        const { onContinue } = step();
        await waitFor(() => expect(botPanel()).toHaveAttribute('data-state', 'unavailable'));
        fireEvent.change(screen.getByRole('textbox', { name: 'Intel bulletin channel' }), { target: { value: INTEL } });
        fireEvent.click(saveButton());
        await waitFor(() => expect(onContinue).toHaveBeenCalledTimes(1));
        expect(h.updateDiscordConfig).toHaveBeenCalledWith({
            newRequestChannelId: '',
            defaultOperationAnnounceChannelId: '',
            eamChannelId: '',
            intelChannelId: INTEL,
            craftingRequestChannelId: '',
        });
    });

    it('a viewer without admin:config:discord gets the words, no read, no picker, and CONTINUE without a write', async () => {
        h.perms = ['admin:config:branding'];
        const { onContinue } = step();
        expect(botPanel()).toHaveAttribute('data-state', 'no-permission');
        expect(botPanel()).toHaveTextContent(ALERTS_COPY.noPermissionTitle);
        expect(h.rpcAction).not.toHaveBeenCalled();
        expect(screen.queryAllByRole('combobox')).toHaveLength(0);
        expect(screen.queryAllByRole('textbox')).toHaveLength(0);
        expect(screen.queryByRole('button', { name: ALERTS_COPY.save })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: ALERTS_COPY.continueWord }));
        await waitFor(() => expect(onContinue).toHaveBeenCalledTimes(1));
        expect(h.updateDiscordConfig).not.toHaveBeenCalled();
    });
});
