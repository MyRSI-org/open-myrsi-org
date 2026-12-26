import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, act, fireEvent } from '@testing-library/react';
import React from 'react';
import type { HydratedOperation, User } from '../types';
import type { OpDiscordChannel } from '../lib/commsBot/shapes';

// =============================================================================
// The operation's own Discord voice channel on the op page, executed against the real components with their contexts mocked and the
// server's answers as operation:get_discord_channel / operation:discord_channel give them.
//   - the Run tab: who is in the channel beside the ORBAT, members by MemberChip, the unlinked as a count only; unseen, no count;
//   - the Comms tab: the channel's line with Open; with none, Retry only for the staff holding operations:manage where the server says
//     it can be made, the refusal in words;
//   - the debrief: "Remove the Discord channel? 1 person is in it", hidden when the org keeps op channels (no offer), when the channel
//     is not ours, without a live count, and for anyone who may not remove it; a count that moved is drawn again with the new count.
// The pure half (components/views/operations/opDiscordChannelModel.ts) is pinned at the bottom.

const h = vi.hoisted(() => ({
    rpc: vi.fn(async (_action: string, _payload: unknown): Promise<unknown> => ({ channel: null })),
    perms: ['operations:manage'] as string[],
    members: new Map<number, User>(),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, organizationId: 'org-1' }, hasPermission: (p: string) => h.perms.includes(p) }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ memberById: h.members }) }));
vi.mock('../components/shared/ui', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../components/shared/ui')>();
    return { ...actual, MemberChip: ({ userId }: { userId: number }) => <span data-testid="member-chip">{`member ${userId}`}</span> };
});

const { OpChannelPeople, OpChannelLine, OpChannelRemoveOffer } = await import('../components/views/operations/OpDiscordChannel');
const model = await import('../components/views/operations/opDiscordChannelModel');

const CH = '700000000000000021';
const op = (over: Partial<HydratedOperation> = {}): HydratedOperation =>
    ({ id: 'op-1', organizationId: 'org-1', name: 'Op Sunrise', status: 'Concluded', viewer: { staff: true }, ...over }) as unknown as HydratedOperation;
const channel = (over: Partial<OpDiscordChannel> = {}): OpDiscordChannel => ({
    channelId: CH, joinHref: `https://discord.com/channels/900000000000000001/${CH}`, ours: true, inChannel: 1,
    people: { userIds: [5], notLinked: 0 }, offerRemove: true, watched: true, ...over,
});
const answer = (v: unknown) => h.rpc.mockImplementation(async (action: string) => (action === 'operation:get_discord_channel' ? v : { ok: true }));
const mount = async (el: React.ReactElement) => { await act(async () => { render(el); }); };

beforeEach(() => {
    h.rpc.mockReset();
    h.perms = ['operations:manage'];
    h.members = new Map([[5, { id: 5, name: 'Chen' } as unknown as User]]);
});
afterEach(() => cleanup());

describe('the Run tab: who is in the channel, beside the ORBAT', () => {
    it('members by MemberChip, anyone not linked as a count only, the live count and Open', async () => {
        answer({ channel: channel({ inChannel: 3, people: { userIds: [5], notLinked: 2 } }) });
        await mount(<OpChannelPeople operation={op({ status: 'Active' } as never)} />);
        expect(screen.getAllByTestId('member-chip').map((c) => c.textContent)).toEqual(['member 5']);
        expect(screen.getByTestId('op-channel-not-linked').textContent).toBe('2 not linked');
        expect(screen.getByTestId('op-channel-count').textContent).toBe('3');
        expect(screen.getByTestId('op-channel-open').getAttribute('href')).toContain(CH);
        expect(screen.getByTestId('op-channel-people').textContent).not.toMatch(/[0-9]{17,20}/);
    });

    it('Discord unseen: no count and nobody claimed; no channel: nothing drawn', async () => {
        answer({ channel: channel({ inChannel: null, people: null }) });
        await mount(<OpChannelPeople operation={op({ status: 'Active' } as never)} />);
        expect(screen.getByTestId('op-channel-unseen')).toBeTruthy();
        expect(screen.getByTestId('op-channel-count').textContent).not.toMatch(/[0-9]/);
        expect(screen.queryByTestId('member-chip')).toBeNull();
        cleanup();
        // No count to vouch for it: nobody is drawn, whatever list came with it.
        answer({ channel: channel({ inChannel: null, people: { userIds: [5], notLinked: 1 } }) });
        await mount(<OpChannelPeople operation={op({ status: 'Active' } as never)} />);
        expect(screen.getByTestId('op-channel-unseen')).toBeTruthy();
        expect(screen.queryByTestId('member-chip')).toBeNull();
        cleanup();
        answer({ channel: null });
        await mount(<OpChannelPeople operation={op({ status: 'Active' } as never)} />);
        expect(screen.queryByTestId('op-channel-people')).toBeNull();
    });
});

describe('the Comms tab: the channel line, and Retry', () => {
    it('a channel: its line with Open', async () => {
        answer({ channel: channel({ offerRemove: false }) });
        await mount(<OpChannelLine operation={op({ status: 'Active' } as never)} />);
        expect(screen.getByTestId('op-channel-line')).toHaveTextContent('The operation\'s Discord channel');
        expect(screen.getByTestId('op-channel-open')).toBeTruthy();
    });

    it('none and makeable: Retry for the staff with operations:manage, which asks make and reads again; its refusal in words', async () => {
        answer({ channel: null, makeable: true });
        await mount(<OpChannelLine operation={op({ status: 'Active' } as never)} />);
        h.rpc.mockImplementationOnce(async () => { throw new Error('The bot can\'t make channels in your server. Check Connections. (ref: r-1)'); });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry' })); });
        expect(h.rpc).toHaveBeenCalledWith('operation:discord_channel', { operationId: 'op-1', act: 'make' });
        expect(screen.getByTestId('op-channel-refusal').textContent).toBe('The bot can\'t make channels in your server. Check Connections.');
    });

    it('hidden, never greyed: not makeable, or a viewer without operations:manage, or not the operation\'s staff', async () => {
        answer({ channel: null, makeable: false });
        await mount(<OpChannelLine operation={op({ status: 'Active' } as never)} />);
        expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
        cleanup();
        answer({ channel: null, makeable: true });
        h.perms = [];
        await mount(<OpChannelLine operation={op({ status: 'Active' } as never)} />);
        expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
        cleanup();
        h.perms = ['operations:manage'];
        await mount(<OpChannelLine operation={op({ status: 'Active', viewer: { staff: false } } as never)} />);
        expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    });

    it('a failed read says so with Try again, never "none"', async () => {
        h.rpc.mockImplementation(async () => { throw new Error('down'); });
        await mount(<OpChannelLine operation={op({ status: 'Active' } as never)} />);
        expect(screen.getByTestId('op-channel-unread')).toHaveTextContent('MyRSI couldn\'t read the Discord channel just now.');
    });
});

describe('the debrief: Remove, with its count', () => {
    it('"Remove the Discord channel? 1 person is in it"; Remove sends the count shown; gone, the offer goes', async () => {
        answer({ channel: channel() });
        await mount(<OpChannelRemoveOffer operation={op()} />);
        expect(screen.getByTestId('op-channel-remove-words').textContent).toBe('Remove the Discord channel? 1 person is in it.');
        answer({ channel: null });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove' })); });
        expect(h.rpc).toHaveBeenCalledWith('operation:discord_channel', { operationId: 'op-1', act: 'remove', expectedCount: 1 });
        expect(screen.queryByTestId('op-channel-remove')).toBeNull();
    });

    it('a count that moved: the words, and the offer drawn again with the new count, which the next press sends', async () => {
        answer({ channel: channel() });
        await mount(<OpChannelRemoveOffer operation={op()} />);
        h.rpc.mockImplementationOnce(async () => ({ ok: false, words: 'The number of people in the channel changed. Look again before removing it.', inChannel: 3 }));
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove' })); });
        expect(screen.getByTestId('op-channel-remove-refusal')).toHaveTextContent('The number of people in the channel changed.');
        expect(screen.getByTestId('op-channel-remove-words').textContent).toBe('Remove the Discord channel? 3 people are in it.');
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove' })); });
        expect(h.rpc).toHaveBeenCalledWith('operation:discord_channel', { operationId: 'op-1', act: 'remove', expectedCount: 3 });
    });

    it('hidden: the org keeps op channels (no offer), not ours, no live count, without operations:manage, not the staff', async () => {
        for (const c of [channel({ offerRemove: false }), channel({ ours: false }), channel({ inChannel: null })]) {
            answer({ channel: c });
            await mount(<OpChannelRemoveOffer operation={op()} />);
            expect(screen.queryByTestId('op-channel-remove')).toBeNull();
            cleanup();
        }
        answer({ channel: channel() });
        h.perms = [];
        await mount(<OpChannelRemoveOffer operation={op()} />);
        expect(screen.queryByTestId('op-channel-remove')).toBeNull();
        cleanup();
        h.perms = ['operations:manage'];
        await mount(<OpChannelRemoveOffer operation={op({ viewer: { staff: false } } as never)} />);
        expect(screen.queryByTestId('op-channel-remove')).toBeNull();
    });
});

describe('card headers in the accent', () => {
    it('the Run tab\'s card and the debrief\'s offer are headed in the accent', async () => {
        answer({ channel: channel() });
        await mount(<OpChannelPeople operation={op({ status: 'Active' } as never)} />);
        expect(screen.getByRole('heading', { name: 'On the Discord channel' }).className).toMatch(/\btext-accent\b/);
        cleanup();
        await mount(<OpChannelRemoveOffer operation={op()} />);
        expect(screen.getByRole('heading', { name: 'Discord channel' }).className).toMatch(/\btext-accent\b/);
    });
});

describe('the pure half', () => {
    it('the offer\'s words count what goes', () => {
        expect(model.removeOfferWords(1)).toBe('Remove the Discord channel? 1 person is in it.');
        expect(model.removeOfferWords(3)).toBe('Remove the Discord channel? 3 people are in it.');
        expect(model.removeOfferWords(0)).toBe('Remove the Discord channel? Nobody is in it.');
    });

    it('an answer that is not the contract is a failed read, never "none"; a foreign join link is dropped', () => {
        expect(model.parseOpChannelRead(null)).toBeNull();
        expect(model.parseOpChannelRead({ channel: { channelId: 5 } })).toBeNull();
        expect(model.parseOpChannelRead({ channel: channel({ joinHref: 'https://evil.example/x' }) })?.channel?.joinHref).toBeNull();
        expect(model.parseOpChannelRead({ channel: null })).toEqual({ channel: null, makeable: false });
    });
});

describe('The Run tab polls only while the bot is on', () => {
    const reads = () => h.rpc.mock.calls.filter(([action]) => action === 'operation:get_discord_channel').length;
    afterEach(() => vi.useRealTimers());

    it('the bot on: read again every 15 s', async () => {
        vi.useFakeTimers();
        answer({ channel: channel({ watched: true }) });
        await mount(<OpChannelPeople operation={op({ status: 'Active' } as never)} />);
        for (const step of [15_100, 15_000]) await act(async () => { await vi.advanceTimersByTimeAsync(step); });
        expect(reads()).toBe(3);
    });

    it('A hidden tab reads nothing (0 an hour, was 240); shown, it reads at once if a tick was missed, never sooner than 15 s', async () => {
        vi.useFakeTimers();
        const show = (state: 'visible' | 'hidden') => {
            Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
        };
        try {
            answer({ channel: channel({ watched: true }) });
            await mount(<OpChannelPeople operation={op({ status: 'Active' } as never)} />);
            expect(reads()).toBe(1);
            await act(async () => { show('hidden'); });
            for (let n = 0; n < 240; n++) await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
            expect(reads()).toBe(1);
            await act(async () => { show('visible'); await vi.advanceTimersByTimeAsync(0); });
            expect(reads()).toBe(2);
            // Hidden and shown again within the 15 s: no read until the next tick.
            await act(async () => { show('hidden'); show('visible'); await vi.advanceTimersByTimeAsync(0); });
            expect(reads()).toBe(2);
            await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
            expect(reads()).toBe(3);
        } finally {
            Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
        }
    });

    it('Shown between two polls (at 44 s), it reads at once and the next poll is 15 s after that read: none at 45 s, one at 59 s', async () => {
        vi.useFakeTimers();
        const show = (state: 'visible' | 'hidden') => {
            Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
        };
        const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
        try {
            answer({ channel: channel({ watched: true }) });
            await mount(<OpChannelPeople operation={op({ status: 'Active' } as never)} />);
            await act(async () => { show('hidden'); });
            await advance(44_000);
            expect(reads()).toBe(1);
            await act(async () => { show('visible'); await vi.advanceTimersByTimeAsync(0); });
            expect(reads()).toBe(2);
            await advance(1_000);
            expect(reads()).toBe(2);
            await advance(13_999);
            expect(reads()).toBe(2);
            await advance(1);
            expect(reads()).toBe(3);
        } finally {
            Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
        }
    });

    it('the bot off, or no channel: one read, no poll', async () => {
        vi.useFakeTimers();
        answer({ channel: channel({ watched: false, people: null, inChannel: null }) });
        await mount(<OpChannelPeople operation={op({ status: 'Active' } as never)} />);
        await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
        expect(reads()).toBe(1);
        cleanup();
        h.rpc.mockReset();
        answer({ channel: null });
        await mount(<OpChannelPeople operation={op({ status: 'Active' } as never)} />);
        await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
        expect(reads()).toBe(1);
    });

    it('the parser keeps the switch, and reads anything else as off', () => {
        expect(model.parseOpChannelRead({ channel: channel({ watched: true }) })?.channel?.watched).toBe(true);
        expect(model.parseOpChannelRead({ channel: { ...channel(), watched: 'yes' } })?.channel?.watched).toBe(false);
    });
});
