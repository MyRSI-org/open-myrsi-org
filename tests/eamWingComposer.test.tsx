import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent, cleanup } from '@testing-library/react';
import type { EamLogEntry, EamReach, EamWingReach, LiveEam } from '../types';
import { formatUserTime } from '../lib/time';
import { EAM_ID_RE } from '../lib/eam';
import { mergeTarget, pickEamReach, transportLines, wingTagWord } from '../components/views/broadcasts/eamModel';

// =============================================================================
// The real composer and the real kit Reach over a fake `broadcast:eam_reach` / `broadcast:eam`.
//   - offered as the kit Reach's `narrow`: "Just my wing (9)", then "Back to everyone (41)"; the
//     figure, the audience ("Your wing: Alpha"), the tiles, the not-reached line and the notes from
//     that side; no Discord tile and no ping for a wing (nothing is posted there);
//   - out of the render with no unit, with nobody else in it, opened from an operation, on a stand-down;
//   - a wing that could not be counted: plain "Just my wing", and pressed, the plain Send (a count
//     never blocks an emergency);
//   - the merge line from that side's own live thread, never the other side's;
//   - the payload carries `reach: 'wing'`, and the retry key takes the reach: narrowing after a lost
//     answer is a new request id, never a replay of the everyone send.
// =============================================================================

const NOW = Date.parse('2026-11-18T20:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();
const PREFS = { timezone: 'UTC', dateFormat: 'iso_24h' } as const;
const hhmm = (ms: number) => formatUserTime(iso(ms), PREFS);
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const wingOf = (over: Partial<Extract<EamWingReach, { state: 'ready' }>> = {}): EamWingReach => ({
    state: 'ready',
    unitName: 'Alpha',
    recipients: 9,
    overCap: 0,
    push: { people: 6, devices: 7, configured: true },
    nets: { state: 'live', people: 3, complete: true, asOf: iso(NOW) },
    noPushNoNet: 2,
    live: null,
    ...over,
});

const reachOf = (over: Partial<EamReach> = {}): EamReach => ({
    recipients: 41,
    overCap: 0,
    push: { people: 29, devices: 33, configured: true },
    nets: { state: 'live', people: 14, complete: true, asOf: iso(NOW) },
    discord: { state: 'set', channelName: 'eam-alerts' },
    noPushNoNet: 12,
    live: null,
    standDown: [],
    sentLastHour: 0,
    checkedAt: iso(NOW),
    wing: wingOf(),
    ...over,
});

class FakeEamActions {
    reach: EamReach = reachOf();
    calls: Array<{ action: string; payload: Record<string, unknown> }> = [];
    failures: Error[] = [];
    private thread = 0;
    readonly rpc = async (action: string, payload: Record<string, unknown> = {}): Promise<unknown> => {
        this.calls.push({ action, payload });
        if (action === 'broadcast:eam_reach') return this.reach;
        if (typeof payload.requestId !== 'string' || !EAM_ID_RE.test(payload.requestId)) throw new Error('bad request id');
        const failure = this.failures.shift();
        if (failure) throw failure;
        this.thread += 1;
        return { eamId: uuid(900 + this.thread), lineId: uuid(950 + this.thread), merged: false, replayed: false, rev: 1, recipients: 9, overCap: 0, sentLastHour: 1, discord: 'not_set' };
    };
    sends() { return this.calls.filter((c) => c.action !== 'broadcast:eam_reach'); }
}

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    live: [] as LiveEam[],
    refresh: vi.fn(async () => undefined),
    rpc: null as unknown as (action: string, payload?: Record<string, unknown>) => Promise<unknown>,
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 7, name: 'Kael Drexler' }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ discordConfig: { eamChannelId: '123456789012345678' } }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ syncedDiscordRoles: [] }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: (a: string, p?: Record<string, unknown>) => h.rpc(a, p) }) }));
vi.mock('../contexts/EamContext', () => ({ useEam: () => ({ live: h.live, refresh: h.refresh }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: () => undefined, confirm: async () => true }) }));
vi.mock('../components/views/broadcasts/EamDeliveryPanel', () => ({
    default: ({ eamId }: { eamId: string }) => <section data-testid="delivery-panel" data-eam={eamId} />,
    EamPersonName: ({ person }: { person: { name: string } }) => <span>{person.name}</span>,
}));

const EamComposer = (await import('../components/eam/EamComposer')).default;
const EamLogTable = (await import('../components/views/broadcasts/EamLogTable')).default;

let server: FakeEamActions;
const flush = async (rounds = 6) => {
    for (let i = 0; i < rounds; i += 1) await act(async () => { await Promise.resolve(); });
};
const open = async (props: Partial<React.ComponentProps<typeof EamComposer>> = {}) => {
    render(<EamComposer open onClose={() => undefined} {...props} />);
    await flush();
};
const field = () => screen.getByLabelText('Message') as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(field(), { target: { value } });
const reach = () => screen.getByRole('group', { name: /Recipients/ });
const tiles = () => Array.from(reach().querySelectorAll('dt')).map((dt) => `${dt.textContent} ${dt.nextElementSibling?.textContent}`);
const wingButton = () => screen.queryByRole('button', { name: /^Just my wing/ });
const press = async (name: RegExp | string) => {
    fireEvent.click(screen.getByRole('button', { name }));
    await flush();
};

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(new Date(NOW));
    server = new FakeEamActions();
    h.rpc = server.rpc;
    h.perms = new Set(['admin:broadcast:eam']);
    h.live = [];
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('narrowing', () => {
    it('"Just my wing (9)" beside Send to 41; pressed, the figure, audience, tiles and lines are the wing\'s', async () => {
        await open();
        expect(screen.getByRole('button', { name: 'Send to 41' })).toBeInTheDocument();
        expect(wingButton()).toHaveTextContent('Just my wing (9)');
        await press('Just my wing (9)');
        expect(reach()).toHaveTextContent('9 people');
        expect(reach()).toHaveTextContent('Your wing: Alpha');
        expect(screen.getByRole('button', { name: 'Send to 9' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Back to everyone (41)' })).toBeInTheDocument();
        // No Discord tile for a wing: nothing is posted there.
        expect(tiles()).toEqual(['Push device 6', 'On a LiveKit net 3']);
        expect(reach()).toHaveTextContent("2 have no push device and aren't on a net. Visible when they open the app.");
        expect(reach()).toHaveTextContent('Not posted to Discord: wing messages stay in the app.');
        expect(reach()).not.toHaveTextContent('Every member who gets emergency messages');
        // No ping for a wing.
        expect(screen.queryByLabelText('Ping')).toBeNull();
        await press('Back to everyone (41)');
        expect(reach()).toHaveTextContent('41 people');
        expect(screen.getByLabelText('Ping')).toBeInTheDocument();
    });

    it('the send carries reach wing and no ping; everyone\'s carries no reach', async () => {
        await open();
        type('Regroup on me.');
        await press('Just my wing (9)');
        await press('Send to 9');
        const [wingSend] = server.sends();
        expect(wingSend.payload).toMatchObject({ reach: 'wing', body: 'Regroup on me.' });
        expect('pingTarget' in wingSend.payload).toBe(false);
        cleanup();
        server = new FakeEamActions();
        h.rpc = server.rpc;
        await open();
        type('Regroup on me.');
        await press('Send to 41');
        const [orgSend] = server.sends();
        expect('reach' in orgSend.payload).toBe(false);
        expect(orgSend.payload.pingTarget).toBe('here');
    });

    it('the retry key takes the reach: a failed everyone send, then narrowed, is a new request id', async () => {
        // No Discord route: neither side pings, so only the reach can tell the two requests apart.
        server.reach = reachOf({ discord: { state: 'not_set' } });
        server.failures = [Object.assign(new Error('lost'), { status: 502 })];
        await open();
        type('Regroup on me.');
        await press('Send to 41');
        await press('Just my wing (9)');
        await press('Send to 9');
        const [first, second] = server.sends();
        expect(first.payload.reach).toBeUndefined();
        expect(second.payload.reach).toBe('wing');
        expect(second.payload.requestId).not.toBe(first.payload.requestId);
    });
});

describe('out of the render', () => {
    it('no unit: no wing offered', async () => {
        server.reach = reachOf({ wing: null });
        await open();
        expect(wingButton()).toBeNull();
    });

    it('nobody else in the wing: not offered', async () => {
        server.reach = reachOf({ wing: wingOf({ recipients: 0 }) });
        await open();
        expect(wingButton()).toBeNull();
    });

    it('opened from an operation: not offered (it goes to everyone)', async () => {
        await open({ operationId: uuid(77) });
        expect(wingButton()).toBeNull();
    });

    it('on a stand-down: not offered', async () => {
        const sentAt = iso(NOW - 30 * 60_000);
        h.live = [{
            id: uuid(1), rev: 1, sentAt, updatedAt: sentAt, live: true,
            lines: [{ id: uuid(501), kind: 'send', rev: 1, body: 'Hold.', templateKey: null, sender: { id: 7, name: 'Kael Drexler' }, at: sentAt }],
            stoodDown: null, you: { ackedRev: 1, sender: true }, acks: { count: 1, of: 41 },
        }];
        await open({ template: 'stand_down' });
        expect(wingButton()).toBeNull();
        expect(screen.queryByRole('button', { name: /Back to everyone/ })).toBeNull();
    });
});

describe('a wing that could not be counted', () => {
    it('plain "Just my wing"; pressed, the plain Send with Back to everyone, and the send still goes', async () => {
        server.reach = reachOf({ wing: { state: 'unavailable', unitName: 'Alpha' } });
        await open();
        expect(wingButton()).toHaveTextContent(/^Just my wing$/);
        await press('Just my wing');
        expect(screen.getByText("Couldn't count recipients.")).toBeInTheDocument();
        expect(screen.getByText('Not posted to Discord: wing messages stay in the app.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Back to everyone (41)' })).toBeInTheDocument();
        type('Regroup on me.');
        await press(/^Send$/);
        expect(server.sends()[0].payload.reach).toBe('wing');
    });
});

describe('a re-read that stops offering the chosen wing', () => {
    const recount = async () => {
        act(() => { window.dispatchEvent(new CustomEvent('app:realtime:eam-update', { detail: { eamId: uuid(1), rev: 1 } })); });
        await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
        await flush();
    };

    it.each([
        ['the sender left their unit', null, "You're no longer in a unit, so you have no wing to message."],
        ['nobody else is in it now', wingOf({ recipients: 0 }), 'No one else in your wing can receive emergency messages.'],
    ] as const)('%s: says so, offers no Send, and never sends to everyone; Back to everyone widens it', async (_case, gone, words) => {
        await open();
        type('Regroup on me.');
        await press('Just my wing (9)');
        server.reach = reachOf({ wing: gone });
        await recount();
        expect(screen.getByText(words)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^Send/ })).toBeNull();
        expect(screen.queryByText('All members with emergency messages')).toBeNull();
        expect(server.sends()).toEqual([]);
        await press('Back to everyone (41)');
        await press('Send to 41');
        expect(server.sends()).toHaveLength(1);
        expect('reach' in server.sends()[0].payload).toBe(false);
    });

    it('nobody left, but the wing\'s own thread is inside its ten minutes: the update still goes to it, never hidden', async () => {
        const sentAt = NOW - 2 * 60_000;
        await open();
        type('Regroup on me.');
        await press('Just my wing (9)');
        server.reach = reachOf({ wing: wingOf({ recipients: 0, live: { eamId: uuid(6), sentAt: iso(sentAt), sender: { id: 7, name: 'Kael Drexler' }, headline: 'Regroup.', recipients: 9 } }) });
        await recount();
        expect(screen.queryByText('No one else in your wing can receive emergency messages.')).toBeNull();
        expect(reach()).toHaveTextContent(`Updates the ${hhmm(sentAt)} message. No new push.`);
        await press('Send to 9');
        expect(server.sends()).toHaveLength(1);
        expect(server.sends()[0].payload.reach).toBe('wing');
    });

    it('the wing offered again: the side the sender chose still holds', async () => {
        await open();
        await press('Just my wing (9)');
        server.reach = reachOf({ wing: null });
        await recount();
        server.reach = reachOf();
        await recount();
        expect(screen.getByRole('button', { name: 'Send to 9' })).toBeInTheDocument();
    });
});

describe('the merge line, per side', () => {
    it('an everyone thread inside ten minutes is not the wing\'s, and the wing\'s own is', async () => {
        const sentAt = NOW - 2 * 60_000;
        server.reach = reachOf({ live: { eamId: uuid(5), sentAt: iso(sentAt), sender: { id: 7, name: 'Kael Drexler' }, headline: 'Abort.', recipients: 41 } });
        await open();
        expect(reach()).toHaveTextContent(`Updates the ${hhmm(sentAt)} message. No new push.`);
        await press('Just my wing (9)');
        expect(reach()).not.toHaveTextContent('Updates the');
        expect(screen.getByRole('button', { name: 'Send to 9' })).toBeInTheDocument();
    });

    it('the wing\'s live thread names the wing\'s merge, and never the everyone side\'s', async () => {
        const sentAt = NOW - 3 * 60_000;
        server.reach = reachOf({ wing: wingOf({ live: { eamId: uuid(6), sentAt: iso(sentAt), sender: { id: 7, name: 'Kael Drexler' }, headline: 'Regroup.', recipients: 9 } }) });
        await open();
        expect(reach()).not.toHaveTextContent('Updates the');
        await press('Just my wing (9)');
        expect(reach()).toHaveTextContent(`Updates the ${hhmm(sentAt)} message. No new push.`);
    });

    it('the wing uncounted: its own live thread is still announced, and the send merges into it', async () => {
        const sentAt = NOW - 4 * 60_000;
        server.reach = reachOf({ wing: { state: 'unavailable', unitName: 'Alpha', live: { eamId: uuid(6), sentAt: iso(sentAt), sender: { id: 7, name: 'Kael Drexler' }, headline: 'Regroup.', recipients: 9 } } });
        await open();
        await press('Just my wing');
        expect(reach()).toHaveTextContent(`Updates the ${hhmm(sentAt)} message. No new push.`);
        expect(pickEamReach({ ...reachOf(), wing: { state: 'unavailable', unitName: 'Alpha', live: { eamId: 'x' } } })).toBeNull();
        expect(pickEamReach({ ...reachOf(), wing: { state: 'unavailable', unitName: 'Alpha', live: null } })?.wing).toEqual({ state: 'unavailable', unitName: 'Alpha', live: null });
    });

    it('before the count lands, a member\'s own wing thread never stands in for everyone\'s merge', () => {
        const sentAt = iso(NOW - 2 * 60_000);
        const wingThread = {
            id: uuid(8), rev: 1, sentAt, updatedAt: sentAt, live: true,
            lines: [{ id: uuid(508), kind: 'send', rev: 1, body: 'Wing.', templateKey: null, sender: { id: 7, name: 'K' }, at: sentAt }],
            stoodDown: null, you: { ackedRev: 1, sender: true }, acks: null, reach: 'wing',
        } as LiveEam;
        expect(mergeTarget(null, [wingThread], NOW, 'org')).toBeNull();
        expect(mergeTarget(null, [{ ...wingThread, reach: undefined }], NOW, 'org')?.eamId).toBe(uuid(8));
    });
});

describe('the tag', () => {
    it('the log names the wing of a wing message through the kit tag, on every width; an everyone message wears none', () => {
        const entry = (n: number, reach: EamLogEntry['reach']): EamLogEntry => ({
            id: uuid(n), sentAt: iso(NOW - n * 60_000), sender: { id: 7, name: 'Kael Drexler' }, headline: `Message ${n}.`, lines: 1,
            recipients: 9, overCap: 0, acknowledged: 3, stoodDown: null, live: true, discord: 'not_set', reach,
        });
        render(<EamLogTable entries={[entry(1, { kind: 'wing', unitName: 'Alpha' }), entry(2, { kind: 'org' })]} selectedId={null} onSelect={() => undefined} />);
        const tags = screen.getAllByTestId('eam-log-row-wing');
        expect(tags.map((t) => t.textContent)).toEqual(['Wing: Alpha']);
    });

    it('the stand-down picker names the wing beside its message', async () => {
        const at = (m: number) => iso(NOW - m * 60_000);
        const liveOf = (n: number, m: number, reach?: 'wing'): LiveEam => ({
            id: uuid(n), rev: 1, sentAt: at(m), updatedAt: at(m), live: true,
            lines: [{ id: uuid(500 + n), kind: 'send', rev: 1, body: `Message ${n}.`, templateKey: null, sender: { id: 7, name: 'Kael Drexler' }, at: at(m) }],
            stoodDown: null, you: { ackedRev: 1, sender: true }, acks: { count: 1, of: 9 }, ...(reach ? { reach } : {}),
        });
        h.live = [liveOf(1, 30, 'wing'), liveOf(2, 40)];
        server.reach = reachOf({
            standDown: [
                { eamId: uuid(1), sentAt: at(30), updatedAt: at(30), headline: 'Message 1.', recipients: 9, reach: { kind: 'wing', unitName: 'Alpha' } },
                { eamId: uuid(2), sentAt: at(40), updatedAt: at(40), headline: 'Message 2.', recipients: 41, reach: { kind: 'org' } },
            ],
        });
        await open({ template: 'stand_down' });
        const options = Array.from(screen.getByLabelText('Message to stand down').querySelectorAll('option')).map((o) => o.textContent);
        expect(options).toEqual([`${hhmm(NOW - 30 * 60_000)} · Message 1. · Wing: Alpha`, `${hhmm(NOW - 40 * 60_000)} · Message 2.`]);
    });
});

describe('the words and the landing guard', () => {
    it('"Wing: {unit}", "Wing" with no name; nothing for everyone', () => {
        expect(wingTagWord({ kind: 'wing', unitName: 'Alpha' })).toBe('Wing: Alpha');
        expect(wingTagWord({ kind: 'wing', unitName: null })).toBe('Wing');
        expect(wingTagWord({ kind: 'org' })).toBeNull();
        expect(wingTagWord(undefined)).toBeNull();
    });

    it('a wing message\'s delivery says it was not posted to Discord, in place of the Discord line', () => {
        expect(transportLines({ discord: 'not_set', reach: { kind: 'wing', unitName: 'Alpha' } }, [], true)).toEqual(['Not posted to Discord: wing messages stay in the app.']);
        expect(transportLines({ discord: 'not_set', reach: { kind: 'org' } }, [], true)).toEqual(["Discord isn't set up."]);
    });

    it('a wing out of shape makes the whole reach unreadable (never a wrong figure on the button)', () => {
        expect(pickEamReach({ ...reachOf(), wing: { state: 'ready', unitName: 'Alpha', recipients: -1 } })).toBeNull();
        expect(pickEamReach({ ...reachOf(), wing: undefined })?.wing).toBeNull();
        expect(pickEamReach(reachOf())?.wing).toEqual(wingOf());
    });
});
