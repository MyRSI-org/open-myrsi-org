import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

// =============================================================================
// Connections › Discord › Commands and voice: the real section over a stubbed read and rpc. Hidden never greyed, nothing to press with no token, a failed read never "off", the same
// action behind Turn on and Check again.
//
// Mutation-proved (mutate3.mjs): the no-token branch dropped; the failed read drawn as off; a failed checklist read drawn as a row of no; the pickers shown while off; Check again wired to another action.
// =============================================================================

const h = vi.hoisted(() => ({
    bot: null as unknown,
    readThrows: false,
    reads: 0,
    rpc: [] as Array<{ action: string; payload: unknown }>,
    answers: {} as Record<string, unknown>,
    rpcThrows: null as null | Error,
}));

vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            expect(q).toBe('discord_bot');
            h.reads += 1;
            if (h.readThrows) throw new Error('down');
            return { discordBot: h.bot };
        },
    },
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        rpcAction: async (action: string, payload: unknown) => {
            h.rpc.push({ action, payload });
            if (h.rpcThrows) throw h.rpcThrows;
            return h.answers[action] ?? {};
        },
    }),
}));

const BotSection = (await import('../components/views/admin/console/connections/BotSection')).default;
const { landBotRead, landChannels } = await import('../components/views/admin/console/connections/connectionsModel');
const { BOT_COMMANDS_REFUSED, BOT_COMMANDS_REFUSED_OFF } = await import('../lib/commsBot/words');

const ALL_YES = { send: true, react: true, connect: true, move: true, manageChannels: true };
const OFF = { configured: true, enabled: false, state: null, keepOpChannels: false, updatedAt: null, checklist: null, inviteHref: null };
const ON = { configured: true, enabled: true, state: 'connecting', keepOpChannels: false, updatedAt: 't', checklist: ALL_YES, inviteHref: 'https://discord.com/oauth2/authorize?client_id=1' };

const onSave = vi.fn(async () => undefined);
const CHANNELS = [{ id: '11', name: 'comms-log', type: 0, parentId: null, position: 1 }];
const CATEGORIES = [{ id: '21', name: 'Operations' }];

function draw(cfg: Record<string, string> = {}) {
    return render(<BotSection channels={CHANNELS} categories={CATEGORIES} cfg={cfg} onSave={onSave} />);
}
const button = (name: string) => screen.getByRole('button', { name });
const noButton = (name: string) => expect(screen.queryByRole('button', { name })).toBeNull();

beforeEach(() => {
    h.bot = OFF;
    h.readThrows = false;
    h.reads = 0;
    h.rpc = [];
    h.answers = {};
    h.rpcThrows = null;
    onSave.mockClear();
});
afterEach(() => cleanup());

describe('what is drawn', () => {
    it('no bot token and nothing on: the portal line and nothing to press', async () => {
        h.bot = { ...OFF, configured: false };
        draw();
        await screen.findByTestId('bot-no-token');
        expect(screen.getByTestId('bot-no-token').textContent).toContain('Someone with the Admin role adds its keys below');
        expect(within(screen.getByTestId('discord-bot')).queryAllByRole('button')).toEqual([]);
        expect(within(screen.getByTestId('discord-bot')).queryAllByRole('combobox')).toEqual([]);
    });

    it('on with no readable token: On and Turn off, says the commands still answer, and never "can be turned on"', async () => {
        h.bot = { ...ON, configured: false, checklist: null };
        draw();
        await screen.findByTestId('bot-switch');
        expect(screen.queryByTestId('bot-no-token')).toBeNull();
        expect(screen.getByTestId('bot-switch').textContent).toContain('On');
        expect(within(screen.getByTestId('discord-bot')).getAllByRole('button').map((b) => b.textContent)).toEqual(['Turn off']);
        const state = screen.getByTestId('bot-state').textContent;
        expect(state).toContain('keep answering until you turn it off');
        expect(state).toContain('Enter them again under Discord keys');
        for (const hidden of ['bot-checklist', 'bot-log-channel', 'bot-op-category', 'bot-keep-op-channels']) expect(screen.queryByTestId(hidden), hidden).toBeNull();
    });

    it('on with no readable token: Turn off still runs its action', async () => {
        h.bot = { ...ON, configured: false, checklist: null };
        draw();
        fireEvent.click(await screen.findByRole('button', { name: 'Turn off' }));
        await waitFor(() => expect(h.reads).toBe(2));
        expect(h.rpc).toEqual([{ action: 'comms:bot_turn_off', payload: {} }]);
    });

    it('a state the worker set gives way to the token that cannot be read', async () => {
        h.bot = { ...ON, configured: false, state: 'url_lost' };
        draw();
        expect((await screen.findByTestId('bot-state')).textContent).not.toContain('Check again');
    });

    it('a read that failed says so and is never "off"', async () => {
        h.readThrows = true;
        draw();
        await screen.findByText(/read this/i);
        expect(screen.queryByTestId('bot-switch')).toBeNull();
        noButton('Turn on');
    });

    it('a body that is not the shape is a read that failed', async () => {
        h.bot = { enabled: 'yes' };
        draw();
        await screen.findByText(/read this/i);
        noButton('Turn on');
    });

    it('off: Turn on, the mandate, and nothing that needs the bot on', async () => {
        draw();
        await screen.findByTestId('bot-switch');
        button('Turn on');
        noButton('Turn off');
        noButton('Check again');
        expect(screen.getByTestId('bot-mandate').textContent).toMatch(/never carries audio, never reads messages, never acts as a person and never reaches a second server/);
        for (const hidden of ['bot-checklist', 'bot-log-channel', 'bot-op-category', 'bot-keep-op-channels']) expect(screen.queryByTestId(hidden), hidden).toBeNull();
    });

    it('on: Check again and Turn off, and everything else', async () => {
        h.bot = ON;
        draw();
        await screen.findByTestId('bot-checklist');
        button('Check again');
        button('Turn off');
        noButton('Turn on');
        for (const shown of ['bot-log-channel', 'bot-op-category', 'bot-keep-op-channels']) screen.getByTestId(shown);
        expect(screen.getByRole('link', { name: /Re-invite the bot/ }).getAttribute('href')).toBe(ON.inviteHref);
    });

    it('the checklist says yes or no for each of the five, in words', async () => {
        h.bot = { ...ON, checklist: { ...ALL_YES, move: false, manageChannels: false } };
        draw();
        await screen.findByTestId('bot-checklist');
        expect(screen.getByTestId('bot-check-send').textContent).toBe('Send messagesYes');
        expect(screen.getByTestId('bot-check-react').textContent).toBe('Add reactionsYes');
        expect(screen.getByTestId('bot-check-connect').textContent).toBe('ConnectYes');
        expect(screen.getByTestId('bot-check-move').textContent).toBe('Move membersNo');
        expect(screen.getByTestId('bot-check-manageChannels').textContent).toBe('Manage channelsNo');
    });

    it('a checklist it could not read says so, and no row reads no', async () => {
        h.bot = { ...ON, checklist: null };
        draw();
        await screen.findByTestId('bot-checklist-unread');
        expect(screen.queryByTestId('bot-check-send')).toBeNull();
        expect(screen.getByTestId('bot-checklist').textContent).not.toMatch(/\bNo\b/);
    });

    for (const [state, words] of [['url_lost', 'Check again puts it back'], ['token_rejected', 'Save a new one under Discord keys']] as const) {
        it(`${state}: says what happened and the way back`, async () => {
            h.bot = { ...ON, state };
            draw();
            expect((await screen.findByTestId('bot-state')).textContent).toContain(words);
        });
    }

    it('the worker\'s other words draw nothing here', async () => {
        h.bot = { ...ON, state: 'connecting' };
        draw();
        await screen.findByTestId('bot-switch');
        expect(screen.queryByTestId('bot-state')).toBeNull();
    });
});

describe('the switch', () => {
    it('Turn on runs the action, and reads the panel again', async () => {
        draw();
        fireEvent.click(await screen.findByRole('button', { name: 'Turn on' }));
        await waitFor(() => expect(h.reads).toBe(2));
        expect(h.rpc).toEqual([{ action: 'comms:bot_turn_on', payload: {} }]);
    });

    it('Check again is the same act', async () => {
        h.bot = ON;
        draw();
        fireEvent.click(await screen.findByRole('button', { name: 'Check again' }));
        await waitFor(() => expect(h.reads).toBe(2));
        expect(h.rpc).toEqual([{ action: 'comms:bot_turn_on', payload: {} }]);
    });

    it('Turn off runs its own action', async () => {
        h.bot = ON;
        draw();
        fireEvent.click(await screen.findByRole('button', { name: 'Turn off' }));
        await waitFor(() => expect(h.reads).toBe(2));
        expect(h.rpc).toEqual([{ action: 'comms:bot_turn_off', payload: {} }]);
    });

    it('a refusal is the server\'s words, in place', async () => {
        h.rpcThrows = new Error('This Discord application answers somewhere else. Give this org a bot of its own.');
        draw();
        fireEvent.click(await screen.findByRole('button', { name: 'Turn on' }));
        expect((await screen.findByTestId('bot-failed')).textContent).toBe('This Discord application answers somewhere else. Give this org a bot of its own.');
    });

    it('Discord would not take the address: the address to paste, with a way to copy it', async () => {
        h.answers['comms:bot_turn_on'] = { ...OFF, pasteAddress: 'https://myrsi.org/api/discord/interactions/x' };
        draw();
        fireEvent.click(await screen.findByRole('button', { name: 'Turn on' }));
        const banner = await screen.findByTestId('bot-paste');
        expect(banner.textContent).toContain('https://myrsi.org/api/discord/interactions/x');
        expect(banner.textContent).toContain('Interactions Endpoint URL');
    });

    it('a later press refused: the address from the earlier press goes, only the refusal stands', async () => {
        h.answers['comms:bot_turn_on'] = { ...OFF, pasteAddress: 'https://myrsi.org/api/discord/interactions/x' };
        draw();
        fireEvent.click(await screen.findByRole('button', { name: 'Turn on' }));
        await screen.findByTestId('bot-paste');
        h.rpcThrows = new Error('Discord refused the bot token. The org owner replaces it in the server settings.');
        fireEvent.click(await screen.findByRole('button', { name: 'Turn on' }));
        await screen.findByTestId('bot-failed');
        expect(screen.queryByTestId('bot-paste')).toBeNull();
    });

    it('no address is shown when Discord took it', async () => {
        h.answers['comms:bot_turn_on'] = { ...ON, pasteAddress: null };
        draw();
        fireEvent.click(await screen.findByRole('button', { name: 'Turn on' }));
        await waitFor(() => expect(h.reads).toBe(2));
        expect(screen.queryByTestId('bot-paste')).toBeNull();
    });

});

describe('after a refusal', () => {
    const A_INVITE = 'https://discord.com/oauth2/authorize?client_id=100000000000000001&guild_id=200000000000000002';
    const B_INVITE = 'https://discord.com/oauth2/authorize?client_id=100000000000000777&guild_id=200000000000000002';
    const ON_A = { ...ON, inviteHref: A_INVITE };
    // The row after a move: the new application, off, its invite ready.
    const OFF_B = { ...OFF, state: 'connecting', updatedAt: 't', inviteHref: B_INVITE };
    const UNREADABLE = 'The bot could not be saved or read. Try again in a moment.';
    const switchReads = (word: string) => waitFor(() => expect(screen.getByTestId('bot-switch').textContent?.startsWith(word)).toBe(true));
    const reinvite = () => screen.queryByRole('link', { name: /Re-invite the bot/ });

    it('a Check again that moved the row: read again, Off, Turn on where Check again was, and the link of the application the row now holds, under words that name that button', async () => {
        h.bot = ON_A;
        draw();
        const again = await screen.findByRole('button', { name: 'Check again' });
        h.bot = OFF_B;
        h.rpcThrows = new Error(BOT_COMMANDS_REFUSED_OFF);
        fireEvent.click(again);
        await switchReads('Off');
        expect(h.reads).toBe(2);
        button('Turn on');
        noButton('Check again');
        expect(screen.getByTestId('bot-failed').textContent).toBe(BOT_COMMANDS_REFUSED_OFF);
        expect(BOT_COMMANDS_REFUSED_OFF).toMatch(/turn it on/);
        expect(reinvite()?.getAttribute('href')).toBe(B_INVITE);
        expect(screen.getByTestId('discord-bot').innerHTML).not.toContain('100000000000000001');
    });

    it('a Check again that changed nothing: still On, Check again and the link, under words that name that button', async () => {
        h.bot = ON_A;
        draw();
        const again = await screen.findByRole('button', { name: 'Check again' });
        h.rpcThrows = new Error(BOT_COMMANDS_REFUSED);
        fireEvent.click(again);
        expect((await screen.findByTestId('bot-failed')).textContent).toBe(BOT_COMMANDS_REFUSED);
        await waitFor(() => expect(h.reads).toBe(2));
        await switchReads('On');
        button('Check again');
        expect(BOT_COMMANDS_REFUSED).toMatch(/check again/);
        expect(reinvite()?.getAttribute('href')).toBe(A_INVITE);
    });

    it('a Turn off that threw with the row already off: read again, Off, and the words stay', async () => {
        h.bot = ON_A;
        draw();
        const off = await screen.findByRole('button', { name: 'Turn off' });
        h.bot = OFF_B;
        h.rpcThrows = new Error(UNREADABLE);
        fireEvent.click(off);
        await switchReads('Off');
        expect(h.reads).toBe(2);
        expect(screen.getByTestId('bot-failed').textContent).toBe(UNREADABLE);
    });

    it('a Turn on that threw with the row already on: read again, On, and the words stay', async () => {
        h.bot = OFF_B;
        draw();
        const turnOn = await screen.findByRole('button', { name: 'Turn on' });
        h.bot = ON_A;
        h.rpcThrows = new Error(UNREADABLE);
        fireEvent.click(turnOn);
        await switchReads('On');
        expect(h.reads).toBe(2);
        expect(screen.getByTestId('bot-failed').textContent).toBe(UNREADABLE);
    });

    for (const name of ['Check again', 'Turn off', 'Turn on']) {
        it(`${name} refused and the read after it failed: says it could not read, no stale switch, the words stay; Try again lands the row`, async () => {
            h.bot = name === 'Turn on' ? OFF_B : ON_A;
            draw();
            const press = await screen.findByRole('button', { name });
            h.rpcThrows = new Error(UNREADABLE);
            h.readThrows = true;
            fireEvent.click(press);
            await screen.findByText(/read this/i);
            expect(screen.queryByTestId('bot-switch')).toBeNull();
            noButton(name);
            expect(screen.getByTestId('bot-failed').textContent).toBe(UNREADABLE);
            h.readThrows = false;
            h.bot = OFF_B;
            fireEvent.click(button('Try again'));
            await switchReads('Off');
            expect(screen.getByTestId('bot-failed').textContent).toBe(UNREADABLE);
        });
    }

    it('a row that is off and names an application: Re-invite beside Turn on, on a plain load', async () => {
        h.bot = OFF_B;
        draw();
        await screen.findByRole('button', { name: 'Turn on' });
        expect(reinvite()?.getAttribute('href')).toBe(B_INVITE);
        expect(reinvite()?.getAttribute('target')).toBe('_blank');
        expect(screen.queryByTestId('bot-checklist')).toBeNull();
    });

    it('a first Turn on refused: the row now names the application, so the link is there for the words that send you to it', async () => {
        draw();
        const turnOn = await screen.findByRole('button', { name: 'Turn on' });
        expect(reinvite()).toBeNull();
        h.bot = OFF_B;
        h.rpcThrows = new Error(BOT_COMMANDS_REFUSED_OFF);
        fireEvent.click(turnOn);
        await waitFor(() => expect(reinvite()?.getAttribute('href')).toBe(B_INVITE));
        expect(screen.getByTestId('bot-failed').textContent).toBe(BOT_COMMANDS_REFUSED_OFF);
        button('Turn on');
    });

    it('no row yet: no link, and no empty row where it would be', async () => {
        draw();
        await screen.findByRole('button', { name: 'Turn on' });
        expect(reinvite()).toBeNull();
        expect(screen.queryByTestId('bot-reinvite')).toBeNull();
    });

    it('on with no readable token: the link of the row\'s application, and still no checklist', async () => {
        h.bot = { ...ON_A, configured: false, checklist: null };
        draw();
        await screen.findByRole('button', { name: 'Turn off' });
        expect(reinvite()?.getAttribute('href')).toBe(A_INVITE);
        expect(screen.queryByTestId('bot-checklist')).toBeNull();
    });

    it('on with everything readable: one link, in the checklist', async () => {
        h.bot = ON_A;
        draw();
        await screen.findByTestId('bot-checklist');
        expect(screen.getAllByRole('link', { name: /Re-invite the bot/ })).toHaveLength(1);
        expect(within(screen.getByTestId('bot-checklist')).getByRole('link', { name: /Re-invite the bot/ }).getAttribute('href')).toBe(A_INVITE);
        expect(screen.queryByTestId('bot-reinvite')).toBeNull();
    });

    it('off with no token and an old row: the portal line and nothing to press, no link either', async () => {
        h.bot = { ...OFF_B, configured: false };
        draw();
        await screen.findByTestId('bot-no-token');
        expect(within(screen.getByTestId('discord-bot')).queryAllByRole('button')).toEqual([]);
        expect(within(screen.getByTestId('discord-bot')).queryAllByRole('link')).toEqual([]);
    });

    it('Turn off with no readable token, Discord unfinished: the note draws under the portal line', async () => {
        h.bot = { ...ON_A, configured: false, checklist: null };
        h.answers['comms:bot_turn_off'] = { configured: false, enabled: false, discordLeft: true };
        draw();
        const off = await screen.findByRole('button', { name: 'Turn off' });
        h.bot = { ...OFF_B, configured: false };
        fireEvent.click(off);
        await screen.findByTestId('bot-no-token');
        expect(screen.getByTestId('bot-discord-left').textContent).toContain('may still show in your server');
    });

    it('Turn off with no readable token, Discord finished: no note', async () => {
        h.bot = { ...ON_A, configured: false, checklist: null };
        h.answers['comms:bot_turn_off'] = { configured: false, enabled: false, discordLeft: false };
        draw();
        const off = await screen.findByRole('button', { name: 'Turn off' });
        h.bot = { ...OFF_B, configured: false };
        fireEvent.click(off);
        await screen.findByTestId('bot-no-token');
        expect(screen.queryByTestId('bot-discord-left')).toBeNull();
    });

    it('Turn off that threw, leaving a row off with no token: the words stay under the portal line', async () => {
        h.bot = { ...ON_A, configured: false, checklist: null };
        draw();
        const off = await screen.findByRole('button', { name: 'Turn off' });
        h.bot = { ...OFF_B, configured: false };
        h.rpcThrows = new Error(UNREADABLE);
        fireEvent.click(off);
        await screen.findByTestId('bot-no-token');
        expect(screen.getByTestId('bot-failed').textContent).toBe(UNREADABLE);
    });
});

describe('the settings', () => {
    beforeEach(() => { h.bot = ON; });

    it('the log channel: this one key, to a channel the bot can post to', async () => {
        draw();
        const select = await within(await screen.findByTestId('bot-log-channel')).findByRole('combobox');
        expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['Not posted', '#comms-log']);
        fireEvent.change(select, { target: { value: '11' } });
        await waitFor(() => expect(onSave).toHaveBeenCalledWith('commsLogChannelId', '11'));
        expect(screen.getByTestId('bot-log-channel').textContent).toContain('Everyone who can read that channel reads these lines.');
    });

    it('the op category: this one key, from the server\'s categories', async () => {
        draw();
        const select = await within(await screen.findByTestId('bot-op-category')).findByRole('combobox');
        expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['No channels made', 'Operations']);
        fireEvent.change(select, { target: { value: '21' } });
        await waitFor(() => expect(onSave).toHaveBeenCalledWith('opChannelCategoryId', '21'));
    });

    it('a value the bot no longer lists stays visible, and never reads as unset', async () => {
        draw({ commsLogChannelId: '99' });
        const select = await within(await screen.findByTestId('bot-log-channel')).findByRole('combobox') as HTMLSelectElement;
        expect(select.value).toBe('99');
        expect(select.selectedOptions[0].textContent).toBe('Not in the bot’s list');
    });

    it('a failed save says so at the row', async () => {
        onSave.mockRejectedValueOnce(new Error('Refused.'));
        draw();
        const select = await within(await screen.findByTestId('bot-op-category')).findByRole('combobox');
        fireEvent.change(select, { target: { value: '21' } });
        expect((await within(screen.getByTestId('bot-op-category')).findByRole('alert')).textContent).toBe('Refused.');
    });

    it('Keep op channels sends the one boolean, and reads again', async () => {
        draw();
        const row = await screen.findByTestId('bot-keep-op-channels');
        fireEvent.click(within(row).getByRole('switch'));
        await waitFor(() => expect(h.reads).toBe(2));
        expect(h.rpc).toEqual([{ action: 'comms:bot_settings', payload: { keepOpChannels: true } }]);
    });

    it('a failed flip says so at the row', async () => {
        h.rpcThrows = new Error('Refused.');
        draw();
        const row = await screen.findByTestId('bot-keep-op-channels');
        fireEvent.click(within(row).getByRole('switch'));
        expect((await within(row).findByRole('alert')).textContent).toBe('Refused.');
    });
});

describe('the off-state note', () => {
    it('Discord did not finish: says the commands may still show', async () => {
        // The section reads again after the press; the next read is the off row.
        h.bot = ON;
        h.answers['comms:bot_turn_off'] = { ...OFF, discordLeft: true };
        draw();
        const offButton = await screen.findByRole('button', { name: 'Turn off' });
        h.bot = OFF;
        fireEvent.click(offButton);
        expect((await screen.findByTestId('bot-discord-left')).textContent).toContain('may still show in your server');
    });

    it('Discord finished: no note', async () => {
        h.bot = ON;
        h.answers['comms:bot_turn_off'] = { ...OFF, discordLeft: false };
        draw();
        const offButton = await screen.findByRole('button', { name: 'Turn off' });
        h.bot = OFF;
        fireEvent.click(offButton);
        await screen.findByRole('button', { name: 'Turn on' });
        expect(screen.queryByTestId('bot-discord-left')).toBeNull();
    });
});

describe('landing what the server sent', () => {
    it('rebuilds field by field: nothing else reaches a screen', () => {
        const landed = landBotRead({ discordBot: { ...ON, publicKey: 'k', botToken: 't', somethingNew: 1 } });
        expect(Object.keys(landed ?? {}).sort()).toEqual(['checklist', 'configured', 'enabled', 'inviteHref', 'keepOpChannels', 'state', 'updatedAt']);
    });

    it('a checklist missing one of the five is no checklist, never a no', () => {
        expect(landBotRead({ discordBot: { ...ON, checklist: { send: true } } })?.checklist).toBeNull();
    });

    it('an invite that is not Discord\'s is not drawn', () => {
        expect(landBotRead({ discordBot: { ...ON, inviteHref: 'https://evil.example.org/' } })?.inviteHref).toBeNull();
    });

    for (const raw of [null, {}, { discordBot: null }, { discordBot: { configured: 'x', enabled: true } }]) {
        it(`${JSON.stringify(raw)} is no answer`, () => expect(landBotRead(raw)).toBeNull());
    }

    it('the channel check keeps the categories, and drops what is not one', () => {
        const landed = landChannels({ channels: [], error: null, guildId: 'g', guildName: 'n', categories: [{ id: '1', name: 'Ops', extra: 1 }, { id: 2 }, null] });
        expect(landed?.categories).toEqual([{ id: '1', name: 'Ops' }]);
    });
});
