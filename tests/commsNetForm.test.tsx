import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react';
import React from 'react';
import type { CommsNet } from '../types';
import type { DiscordChannelsRead, NetDiscordRolesRead } from '../lib/commsBot/shapes';

// The discard question (useDiscardQuestion) asks through useNotification's confirm.
vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));

// =============================================================================
// The net form's Discord channel is PICKED from the guild's channels the bot lists, never typed. Executed against the real
// EditNetModal.
//   - the channels of the net's kind, under their Discord categories; a channel another net carries is not offered, its own is;
//   - "A join link only. MyRSI doesn't watch the channel." only while the bot is off (never when on, never when unknown);
//   - on a Discord voice net with the bot on, the note the channel will carry is shown before the save;
//   - a failed read says so with Try again, never an empty picker; a saved channel the bot no longer lists stays bound.
//   - the server's refusal words stand in the form ("That channel already carries Hangar Bay.").
// The pure half (components/views/tools/commsNetChannels.ts) is pinned at the bottom.

const { EditNetModal } = await import('../components/views/tools/CommsNetForm');
const { channelOptions, channelHint } = await import('../components/views/tools/commsNetChannels');
const { drawnColour, MARK_FLOOR } = await import('../lib/orgTheme');

const OPS_CAT = '100000000000000001';
const BAY = '700000000000000001';
const DECK = '700000000000000002';
const LOOSE = '700000000000000003';
const TEXT = '700000000000000004';
const TAKEN = '700000000000000005';

const net = (over: Partial<CommsNet> = {}): CommsNet => ({
    key: 'net:0f7c1d2e-3a4b-4c5d-8e9f-a0b1c2d3e4f5', scope: 'standing', carrier: 'discord_voice', name: 'Hangar Bay', legacyName: null,
    purpose: null, frequency: null, callsign: null, address: null, port: null, url: null, discordChannelId: null, sortOrder: 10,
    isStartNet: false, access: { hear: [], speak: [] }, ...over,
});

const read = (over: Partial<Extract<DiscordChannelsRead, { ok: true }>> = {}): DiscordChannelsRead => ({
    ok: true, guildName: 'Test guild', botOn: true,
    categories: [{ id: OPS_CAT, name: 'Operations' }],
    channels: [
        { id: BAY, name: 'hangar-bay', kind: 'voice', parentId: OPS_CAT, taken: false, carriedBy: null },
        { id: DECK, name: 'flight-deck', kind: 'voice', parentId: OPS_CAT, taken: false, carriedBy: null },
        { id: LOOSE, name: 'lobby', kind: 'voice', parentId: null, taken: false, carriedBy: null },
        { id: TEXT, name: 'ops-chat', kind: 'text', parentId: OPS_CAT, taken: false, carriedBy: null },
        { id: TAKEN, name: 'dispatch', kind: 'voice', parentId: OPS_CAT, taken: true, carriedBy: 'channel:dispatch' },
    ],
    ...over,
});

const mount = async (n: CommsNet, answer: () => Promise<DiscordChannelsRead>, onSaveDetails = vi.fn(async () => {})) => {
    const readChannels = vi.fn(answer);
    await act(async () => {
        render(
            <EditNetModal
                net={n} units={[]} roles={[]} permissions={[]} canEditUnits={false}
                onClose={() => {}} onSaveDetails={onSaveDetails} onSaveList={async () => {}} onSaved={() => {}}
                readChannels={readChannels}
            />,
        );
    });
    return { readChannels, onSaveDetails };
};
const picker = () => screen.getByTestId('channel-picker') as HTMLSelectElement;
const offered = () => Array.from(picker().querySelectorAll('option')).map((o) => o.textContent);

afterEach(() => cleanup());

describe('the channel is picked, never typed', () => {
    it('a Discord voice net: the voice channels under their categories, no text channel, no typed id; the pick is what is saved', async () => {
        const { onSaveDetails } = await mount(net(), async () => read());
        expect(screen.queryByRole('textbox', { name: /channel/i })).toBeNull();
        expect(offered()).toEqual(['No channel', 'lobby', 'hangar-bay', 'flight-deck']);
        expect(picker().querySelector('optgroup')?.getAttribute('label')).toBe('Operations');
        fireEvent.change(picker(), { target: { value: DECK } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
        expect(onSaveDetails).toHaveBeenCalledWith({ discordChannelId: DECK });
    });

    it('a Discord text net is offered text channels only', async () => {
        await mount(net({ carrier: 'discord_text' }), async () => read());
        expect(offered()).toEqual(['No channel', 'ops-chat']);
    });

    it('a channel another net carries is not offered; the net\'s own channel is', async () => {
        await mount(net(), async () => read());
        expect(offered()).not.toContain('dispatch');
        cleanup();
        await mount(net({ key: 'channel:dispatch', discordChannelId: TAKEN }), async () => read());
        expect(offered()).toContain('dispatch');
        expect(picker().value).toBe(TAKEN);
    });

    it('a saved channel the bot no longer lists keeps its own row, so opening the form never unbinds it', async () => {
        const gone = '700000000000000099';
        const { onSaveDetails } = await mount(net({ discordChannelId: gone }), async () => read());
        expect(picker().value).toBe(gone);
        expect(offered()).toContain('A channel MyRSI can\'t find');
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
        expect(onSaveDetails).not.toHaveBeenCalled();
    });
});

describe('the words follow the bot', () => {
    const JOIN_ONLY = 'A join link only. MyRSI doesn\'t watch the channel.';

    it('the bot off: "A join link only" and no note; on: the picker\'s rule and the note the channel carries', async () => {
        await mount(net({ discordChannelId: BAY }), async () => read({ botOn: false }));
        expect(screen.getByTestId('net-channel')).toHaveTextContent(JOIN_ONLY);
        expect(screen.queryByTestId('channel-note')).toBeNull();
        cleanup();
        await mount(net({ discordChannelId: BAY }), async () => read({ botOn: true }));
        expect(screen.getByTestId('net-channel')).not.toHaveTextContent(JOIN_ONLY);
        expect(screen.getByTestId('net-channel')).toHaveTextContent('One channel per net, one net per channel.');
        expect(screen.getByTestId('channel-note')).toHaveTextContent('This channel is the MyRSI net Hangar Bay. While the MyRSI bot is on, dispatchers see who is in it.');
        // The block's head is the accent.
        expect(screen.getByTestId('channel-note').firstElementChild?.className).toMatch(/\btext-accent\b/);
    });

    it('the bot unknown (its read failed): neither sentence is claimed', async () => {
        await mount(net({ discordChannelId: BAY }), async () => read({ botOn: null }));
        expect(screen.getByTestId('net-channel')).not.toHaveTextContent(JOIN_ONLY);
        expect(screen.queryByTestId('channel-note')).toBeNull();
    });
});

describe('a picker that could not be read says so', () => {
    it('a failed read: the words and Try again, never an empty list; Try again reads again', async () => {
        let fail = true;
        const { readChannels } = await mount(net(), async () => { if (fail) throw new Error('down'); return read(); });
        expect(screen.queryByTestId('channel-picker')).toBeNull();
        const unread = screen.getByTestId('channel-unread');
        expect(unread).toHaveTextContent('MyRSI couldn\'t read your Discord server just now.');
        fail = false;
        await act(async () => { fireEvent.click(within(unread).getByRole('button', { name: 'Try again' })); });
        expect(readChannels).toHaveBeenCalledTimes(2);
        expect(picker()).toBeInTheDocument();
    });

    it('no bot connected: the server\'s words, and nothing to retry', async () => {
        await mount(net(), async () => ({ ok: false, reason: 'not_configured', words: 'Connect a Discord bot in Connections first.' }));
        const unread = screen.getByTestId('channel-unread');
        expect(unread).toHaveTextContent('Connect a Discord bot in Connections first.');
        expect(within(unread).queryByRole('button')).toBeNull();
    });

    it('the server\'s refusal words stand in the form', async () => {
        const refuse = vi.fn(async () => { throw new Error('That channel already carries Hangar Bay.'); });
        await mount(net({ name: 'Rescue' }), async () => read(), refuse);
        fireEvent.change(picker(), { target: { value: BAY } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
        expect(screen.getByTestId('edit-net-error')).toHaveTextContent('That channel already carries Hangar Bay.');
    });
});

describe('the pure half', () => {
    it('channelHint: the join-link sentence only while off', () => {
        expect(channelHint('discord_voice', false)).toBe('A join link only. MyRSI doesn\'t watch the channel.');
        expect(channelHint('livekit', false)).toBe('A join link only. MyRSI doesn\'t watch the channel.');
        expect(channelHint('discord_voice', true)).not.toMatch(/join link/);
        expect(channelHint('discord_voice', null)).toBeUndefined();
    });

    it('channelOptions: a LiveKit net\'s join link is a voice channel; the guild\'s category order', () => {
        const r = read({ categories: [{ id: '100000000000000002', name: 'Social' }, { id: OPS_CAT, name: 'Operations' }] });
        if (!r.ok) throw new Error('fixture');
        const o = channelOptions(r, net({ carrier: 'livekit' }), '');
        expect(o.groups.map((g) => g.label)).toEqual([null, 'Operations']);
        expect(o.groups.flatMap((g) => g.channels.map((c) => c.id))).toEqual([LOOSE, BAY, DECK]);
        expect(o.unknown).toBeNull();
    });
});

// =============================================================================
// 1g "Who may hear it" (small-drawn 1/2): on a net with a Discord channel, each role on the saved hear list and the Discord role
// the role map grants it, synced or not, read through comms:net_discord_roles. Never drawn without a channel; a failed read says so.
// =============================================================================

describe('Who may hear it', () => {
    const ROLES = [{ id: 103, name: 'Dispatcher' }, { id: 150, name: 'Quartermaster' }] as never;
    const mountRoles = async (n: CommsNet, readDiscordRoles?: () => Promise<NetDiscordRolesRead>) => {
        await act(async () => {
            render(
                <EditNetModal
                    net={n} units={[]} roles={ROLES} permissions={[]} canEditUnits={false}
                    onClose={() => {}} onSaveDetails={async () => {}} onSaveList={async () => {}} onSaved={() => {}}
                    readChannels={async () => read()} readDiscordRoles={readDiscordRoles}
                />,
            );
        });
    };
    const ANSWER: NetDiscordRolesRead = {
        roles: [
            { roleId: 103, discord: [{ name: 'Dispatch', color: '#3366ff', synced: true }, { name: null, color: null, synced: false }] },
            { roleId: 150, discord: [] },
        ],
    };

    it('a bound net: each role with its Discord role, Synced or Not synced, and a role with none says so', async () => {
        const reader = vi.fn(async () => ANSWER);
        await mountRoles(net({ discordChannelId: BAY }), reader);
        const block = screen.getByTestId('net-who-hears');
        expect(within(block).getByText('Who may hear it')).toBeTruthy();
        const rows = within(block).getAllByRole('listitem').map((li) => li.textContent);
        expect(rows).toEqual(['DispatcherDispatchSyncedA Discord roleNot synced', 'QuartermasterNo Discord role']);
        expect(reader).toHaveBeenCalledTimes(1);
    });

    // Light mode, item 5: the dot is Discord's colour drawn through lib/orgTheme.ts drawnColour. Killed by drawing `d.color`
    // raw on light (a pale role stands under 3:1 on the well) or fitting it on dark.
    it('light mode: a Discord role\'s dot is its colour as stored on dark and fitted for a mark on light', async () => {
        const pale: NetDiscordRolesRead = { roles: [{ roleId: 103, discord: [{ name: 'Dispatch', color: '#a5f3fc', synced: true }] }] };
        const rgbOf = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
        const dot = () => screen.getByTestId('net-who-hears').querySelector('span.size-2.rounded-full') as HTMLElement;
        await mountRoles(net({ discordChannelId: BAY }), async () => pale);
        expect(dot().style.backgroundColor).toBe('rgb(165, 243, 252)');
        cleanup();
        document.body.setAttribute('data-ground', 'light');
        try {
            await mountRoles(net({ discordChannelId: BAY }), async () => pale);
            const fitted = drawnColour('#a5f3fc', 'light', MARK_FLOOR)!;
            expect(fitted).not.toBe('#a5f3fc');
            expect(dot().style.backgroundColor).toBe(rgbOf(fitted));
        } finally {
            document.body.removeAttribute('data-ground');
        }
    });

    it('no channel picked: no block and no read; no reader: no block', async () => {
        const reader = vi.fn(async () => ANSWER);
        await mountRoles(net(), reader);
        expect(screen.queryByTestId('net-who-hears')).toBeNull();
        expect(reader).not.toHaveBeenCalled();
        cleanup();
        await mountRoles(net({ discordChannelId: BAY }));
        expect(screen.queryByTestId('net-who-hears')).toBeNull();
    });

    it('a failed read says so with Try again, never an empty block; no named role to hear it says no Discord role is mapped', async () => {
        const reader = vi.fn<() => Promise<NetDiscordRolesRead>>().mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce({ roles: [] });
        await mountRoles(net({ discordChannelId: BAY }), reader);
        const block = screen.getByTestId('net-who-hears');
        expect(block.textContent).toContain("MyRSI couldn't read the Discord role map.");
        await act(async () => { fireEvent.click(within(block).getByRole('button', { name: 'Try again' })); });
        expect(reader).toHaveBeenCalledTimes(2);
        expect(screen.getByTestId('net-who-hears').textContent).toContain('No named role is expected to listen, so no Discord role is mapped to this net.');
    });
});

describe('the answer as the browser lands it (parseNetDiscordRoles)', () => {
    it('rebuilt field by field: a name only on a synced role, a colour only in #rrggbb, anything else null', async () => {
        const { parseNetDiscordRoles } = await import('../lib/commsBot/shapes');
        expect(parseNetDiscordRoles({ roles: [{ roleId: 103, discord: [{ name: 'Dispatch', color: '#3366ff', synced: true, id: '500000000000000001' }, { name: 'stale', color: 'red', synced: false }] }] }))
            .toEqual({ roles: [{ roleId: 103, discord: [{ name: 'Dispatch', color: '#3366ff', synced: true }, { name: null, color: null, synced: false }] }] });
        expect(parseNetDiscordRoles(null)).toBeNull();
        expect(parseNetDiscordRoles({ roles: [{ roleId: '103', discord: [] }] })).toBeNull();
        expect(parseNetDiscordRoles({ roles: [{ roleId: 103, discord: [{ name: 'x' }] }] })).toBeNull();
    });
});
