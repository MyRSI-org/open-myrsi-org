import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, act, fireEvent, cleanup } from '@testing-library/react';
import type { EamReach, LiveEam } from '../types';
import { formatUserTime } from '../lib/time';
import { EAM_ID_RE, normaliseEamBody, isEamTemplateKey, isEamDiscordPing } from '../lib/eam';
import { NAV_GROUPS } from '../lib/navManifest';

// =============================================================================
// The emergency action message composer. The real composer and the real kit Reach, over a fake of
// the three `broadcast:` actions modelled on the server's contract (Lane B): the reach is counts
// only, a send validates its payload and REPLAYS a repeated requestId, a refusal comes back the way
// the api service throws it (status + body). What this pins.
//   - the sender permission or nothing; the field focused on open; 140 characters counted as the
//     database counts them, typing stopped there and a paste past it refused whole (never cut);
//   - the six templates write editable words, and the template key rides only while it applies;
//   - the reach: "Every member who gets emergency messages" (never "on duty"), the three tiles, the
//     honest not-reached line, the transport gaps, the rate and cap lines — and no name, ever;
//   - a failed or slow count never blocks Send; a retry of the same words is the same requestId;
//   - a merge is said before sending; the Stand down chip shows only while a message is live and
//     sends `broadcast:eam_stand_down`, never inferred from the words;
//   - no date, time or later control anywhere; the kit Modal's sheet on a phone;
//   - after sending, the composer becomes "Who didn't get it" for that message.
// =============================================================================

const NOW = Date.parse('2026-10-02T20:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();
const PREFS = { timezone: 'UTC', dateFormat: 'iso_24h' } as const;
const hhmm = (ms: number) => formatUserTime(iso(ms), PREFS);
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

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
    ...over,
});

const liveEam = (n: number, over: Partial<LiveEam> = {}): LiveEam => {
    const sentAt = over.sentAt ?? iso(NOW - 30 * 60_000);
    return {
        id: uuid(n), rev: 1, sentAt, updatedAt: sentAt, live: true,
        lines: [{ id: uuid(500 + n), kind: 'send', rev: 1, body: `Message ${n}. More words.`, templateKey: null, sender: { id: 7, name: 'Kael Drexler' }, at: sentAt }],
        stoodDown: null, you: { ackedRev: 1, sender: true }, acks: { count: 3, of: 41 },
        ...over,
    };
};

const refusal = (status: number, message: string, code?: string) =>
    Object.assign(new Error(`${message} (ref: abc)`), { status, body: { message, requestId: 'abc', ...(code ? { code } : {}) }, ...(code ? { code } : {}) });

/** The server's three actions, as far as the composer can tell them apart. */
class FakeEamActions {
    reach: EamReach | Error | 'pending' = reachOf();
    calls: Array<{ action: string; payload: Record<string, unknown> }> = [];
    failures: Error[] = [];
    merged = false;
    private byRequest = new Map<string, Record<string, unknown>>();
    private thread = 0;

    readonly rpc = async (action: string, payload: Record<string, unknown> = {}): Promise<unknown> => {
        this.calls.push({ action, payload });
        if (action === 'broadcast:eam_reach') {
            if (this.reach === 'pending') return new Promise(() => undefined);
            if (this.reach instanceof Error) throw this.reach;
            return this.reach;
        }
        if (action !== 'broadcast:eam' && action !== 'broadcast:eam_stand_down') throw refusal(403, 'Unknown action');
        // The contract: a uuid request id; a message the server's own rule admits; the optional keys in shape.
        if (typeof payload.requestId !== 'string' || !EAM_ID_RE.test(payload.requestId)) throw refusal(400, 'Bad request id');
        const body = normaliseEamBody(payload.body);
        if (!body.ok || body.body !== payload.body) throw refusal(400, 'Write the message first.');
        if (payload.templateKey !== undefined && !isEamTemplateKey(payload.templateKey)) throw refusal(400, 'Bad template');
        if (payload.pingTarget !== undefined && !isEamDiscordPing(payload.pingTarget)) throw refusal(400, 'Bad ping');
        const replay = this.byRequest.get(payload.requestId);
        if (replay) return { ...replay, replayed: true };
        const failure = this.failures.shift();
        if (failure) throw failure;
        let result: Record<string, unknown>;
        if (action === 'broadcast:eam_stand_down') {
            if (typeof payload.eamId !== 'string' || !EAM_ID_RE.test(payload.eamId)) throw refusal(400, 'Bad id');
            result = { eamId: payload.eamId, rev: 2, recipients: 41, replayed: false, discord: 'edited' };
        } else {
            this.thread += 1;
            result = { eamId: uuid(900 + this.thread), lineId: uuid(950 + this.thread), merged: this.merged, replayed: false, rev: this.merged ? 2 : 1, recipients: 41, overCap: 0, sentLastHour: 1, discord: 'posted' };
        }
        this.byRequest.set(payload.requestId, result);
        return result;
    };

    sends() { return this.calls.filter((c) => c.action !== 'broadcast:eam_reach'); }
    reads() { return this.calls.filter((c) => c.action === 'broadcast:eam_reach').length; }
}

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    live: [] as LiveEam[],
    refresh: vi.fn(async () => undefined),
    discordConfig: {} as { eamChannelId?: string; eamPingRoleId?: string },
    roles: [] as Array<{ id: string; name: string; color: string }>,
    rpc: null as unknown as (action: string, payload?: Record<string, unknown>) => Promise<unknown>,
    /** The viewer's date preferences (their timezone; a preset the EAM's own clock ignores). */
    prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } as { timezone: string; dateFormat: string },
    /** The dashboard's discard question (the kit's confirm()). */
    confirm: vi.fn(async (_o?: unknown) => true),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 7, name: 'Kael Drexler' }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => ({ prefs: h.prefs }),
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ discordConfig: h.discordConfig }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ syncedDiscordRoles: h.roles }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: (a: string, p?: Record<string, unknown>) => h.rpc(a, p) }) }));
vi.mock('../contexts/EamContext', () => ({ useEam: () => ({ live: h.live, refresh: h.refresh }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: () => undefined, confirm: (o: unknown) => h.confirm(o) }) }));
// The panel the composer becomes has its own tests (tests/eamDeliveryPanel.test.tsx).
vi.mock('../components/views/broadcasts/EamDeliveryPanel', () => ({
    default: ({ eamId, headingRef, personLink }: { eamId: string; headingRef?: React.Ref<HTMLHeadingElement>; personLink?: string }) => (
        <section data-testid="delivery-panel" data-eam={eamId} data-person-link={personLink ?? 'record'}><h2 ref={headingRef} tabIndex={-1}>Who didn&apos;t get it</h2></section>
    ),
}));

const EamComposer = (await import('../components/eam/EamComposer')).default;
const { SKELETON_DELAY_MS } = await import('../components/shared/ui/surface/useShownAfter');

let server: FakeEamActions;
const onClose = vi.fn();

const flush = async (rounds = 6) => {
    for (let i = 0; i < rounds; i += 1) await act(async () => { await Promise.resolve(); });
};
const advance = async (ms: number) => {
    await act(async () => { vi.advanceTimersByTime(ms); });
    await flush();
};
const open = async (props: Partial<React.ComponentProps<typeof EamComposer>> = {}) => {
    const utils = render(<EamComposer open onClose={onClose} {...props} />);
    await flush();
    return utils;
};
const field = () => screen.getByLabelText('Message') as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(field(), { target: { value } });
const reach = () => screen.getByRole('group', { name: /This will reach/ });
const tiles = () => Array.from(reach().querySelectorAll('dt')).map((dt) => `${dt.textContent} ${dt.nextElementSibling?.textContent}`);
const sendButton = () => screen.getByRole('button', { name: /^(Send to [\d,]+|Send)$/ });
const chip = (name: string) => screen.getByRole('button', { name });

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(new Date(NOW));
    server = new FakeEamActions();
    h.rpc = server.rpc;
    h.perms = new Set(['admin:broadcast:eam']);
    h.live = [];
    h.refresh.mockClear();
    h.discordConfig = { eamChannelId: '123456789012345678' };
    h.roles = [{ id: '223456789012345678', name: 'Wing leads', color: '#fff' }];
    h.prefs = { timezone: 'UTC', dateFormat: 'iso_24h' };
    h.confirm.mockReset();
    h.confirm.mockResolvedValue(true);
    onClose.mockClear();
});

// The discard sweep, shape F: the composer holds what is typed or picked against what it opened with.
describe('closing with words typed asks first', () => {
    const cancel = async () => { await act(async () => { fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true })); }); await flush(); };
    it('untouched, Esc closes at once; typed, Esc asks, Keep holds the words, and Discard closes', async () => {
        await open();
        await cancel();
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(h.confirm).not.toHaveBeenCalled();
        cleanup();
        onClose.mockClear();

        await open();
        type('Hostiles at the station');
        h.confirm.mockResolvedValueOnce(false);
        await cancel();
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(h.confirm.mock.calls[0][0]).toMatchObject({ title: 'Discard your changes?', confirmText: 'Discard' });
        expect(onClose).not.toHaveBeenCalled();
        expect(field()).toHaveValue('Hostiles at the station');
        await cancel();
        expect(h.confirm).toHaveBeenCalledTimes(2);
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('who sees it', () => {
    it('nothing when closed, and nothing without the sender permission (a Client never holds it)', async () => {
        const closed = render(<EamComposer open={false} onClose={onClose} />);
        expect(closed.container).toBeEmptyDOMElement();
        closed.unmount();
        h.perms = new Set(['user:receive:eam', 'radio:manage', 'admin:access']);
        const { container } = await open();
        expect(container).toBeEmptyDOMElement();
        expect(server.calls).toEqual([]);
    });

    it('the kit Modal: titled, "Sent as {name}", a bottom sheet on a phone', async () => {
        await open();
        const dialog = screen.getByRole('dialog', { name: 'Emergency action message' });
        expect(dialog.tagName).toBe('DIALOG');
        expect(dialog).toHaveAccessibleDescription('Sent as Kael Drexler');
        expect(dialog.className).toContain('max-md:mt-auto');
    });
});

describe('the message', () => {
    it('is focused on open, labelled Message, and counted "0 / 140"', async () => {
        await open();
        expect(document.activeElement).toBe(field());
        expect(screen.getByTestId('eam-counter')).toHaveTextContent('0 / 140');
        expect(field()).toHaveAttribute('aria-describedby', expect.stringContaining(screen.getByTestId('eam-counter').id));
    });

    it('typing stops at 140 characters, counted as the database counts them (an emoji is one)', async () => {
        await open();
        type('a'.repeat(140));
        expect(field().value).toHaveLength(140);
        type('a'.repeat(141));
        expect(field().value).toBe('a'.repeat(140));
        expect(screen.getByRole('alert')).toHaveTextContent('Keep it to 140 characters.');
        // 139 letters and one astral character: 141 UTF-16 units, 140 characters — admitted.
        type(`${'b'.repeat(139)}🚀`);
        expect(field().value).toBe(`${'b'.repeat(139)}🚀`);
        expect(screen.getByTestId('eam-counter')).toHaveTextContent('140 / 140');
        expect(screen.queryByText('Keep it to 140 characters.')).toBeNull();
    });

    it('a paste past 140 is refused whole, never cut: what was there stays', async () => {
        await open();
        type('Break off and RTB. ');
        type(`Break off and RTB. ${'x'.repeat(200)}`);
        expect(field().value).toBe('Break off and RTB. ');
        expect(screen.getByRole('alert')).toHaveTextContent('Keep it to 140 characters.');
    });

    it('the counter turns warn at 130', async () => {
        await open();
        type('c'.repeat(129));
        expect(screen.getByTestId('eam-counter').className).toContain('text-faint');
        type('c'.repeat(130));
        expect(screen.getByTestId('eam-counter').className).toContain('text-warn');
    });

    it('Enter writes no newline and sends nothing', async () => {
        await open();
        type('Abort.');
        const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
        act(() => { field().dispatchEvent(ev); });
        expect(ev.defaultPrevented).toBe(true);
        expect(server.sends()).toEqual([]);
    });

    it('a hidden character is said, and the send waits for it to go', async () => {
        await open();
        type('Abort\u0007 now.');
        expect(screen.getByRole('alert')).toHaveTextContent('It has a hidden character. Type it again.');
        expect(sendButton()).toBeDisabled();
    });

    it('no date, time or later control anywhere: an EAM is never scheduled', async () => {
        await open();
        expect(document.querySelector('input[type="date"], input[type="time"], input[type="datetime-local"], input[type="month"], input[type="week"]')).toBeNull();
        expect(document.body.textContent).not.toMatch(/schedul|later|send at|delay/i);
    });
});

describe('the templates', () => {
    it('the five chips, no Stand down while nothing is live; each writes editable words and marks itself', async () => {
        await open();
        const group = screen.getByRole('group', { name: 'Fill it in for me' });
        expect(within(group).getAllByRole('button').map((b) => b.textContent)).toEqual([
            'Break off and RTB', 'Abort the operation', 'Regroup on me', 'Medical, all hands', 'Hostile contact',
        ]);
        fireEvent.click(chip('Regroup on me'));
        expect(field().value).toBe('Regroup on me at ');
        expect(document.activeElement).toBe(field());
        expect(chip('Regroup on me')).toHaveAttribute('aria-pressed', 'true');
        type('Regroup on me at the salvage field.');
        fireEvent.click(chip('Break off and RTB'));
        // The template's words swap; the detail the sender typed stays.
        expect(field().value).toBe('Break off and RTB. the salvage field.');
        expect(chip('Break off and RTB')).toHaveAttribute('aria-pressed', 'true');
        expect(chip('Regroup on me')).toHaveAttribute('aria-pressed', 'false');
    });

    it('free text typed first becomes the detail after the template', async () => {
        await open();
        type('Two Idris on the field.');
        fireEvent.click(chip('Hostile contact'));
        expect(field().value).toBe('Hostile contact at Two Idris on the field.');
    });

    it('a template that would not fit is refused, never cut', async () => {
        await open();
        type('y'.repeat(130));
        fireEvent.click(chip('Medical, all hands'));
        expect(field().value).toBe('y'.repeat(130));
        expect(screen.getByRole('alert')).toHaveTextContent('Keep it to 140 characters.');
    });

    it('the template key rides while the words still start with it, and goes once they are edited away', async () => {
        await open();
        fireEvent.click(chip('Break off and RTB'));
        type('Break off and RTB. All wings to Olisar.');
        fireEvent.click(sendButton());
        await flush();
        expect(server.sends()[0].payload).toMatchObject({ body: 'Break off and RTB. All wings to Olisar.', templateKey: 'rtb' });
        cleanup();
        await open();
        fireEvent.click(chip('Break off and RTB'));
        type('Break off now. All wings to Olisar.');
        fireEvent.click(sendButton());
        await flush();
        expect(server.sends()[1].payload).not.toHaveProperty('templateKey');
    });
});

describe('the reach, stated before sending', () => {
    it('the figure, who it counts (never "on duty"), the three tiles, the honest not-reached line, the floor', async () => {
        await open();
        expect(reach()).toHaveTextContent('This will reach41 people· Every member who gets emergency messages');
        expect(tiles()).toEqual(['Push device 29', 'On a LiveKit net 14', 'Discord · #eam-alerts ·']);
        expect(reach()).toHaveTextContent("12 have no push device and aren't on a net. They'll see it when they open the app or Discord.");
        expect(reach()).toHaveTextContent("Can't be muted.");
        expect(document.body.textContent).not.toMatch(/on duty|cannot be reached at all|named after sending|no confirm step/i);
        expect(sendButton()).toHaveTextContent('Send to 41');
    });

    it('names nobody before sending: no "Named on tap", and no member name anywhere in the reach', async () => {
        await open();
        expect(within(reach()).queryByRole('button', { name: 'Named on tap' })).toBeNull();
        expect(reach().textContent).not.toMatch(/Member|Drexler/);
    });

    it('one not reached reads in the singular', async () => {
        server.reach = reachOf({ noPushNoNet: 1 });
        await open();
        expect(reach()).toHaveTextContent("1 has no push device and isn't on a net. They'll see it when they open the app or Discord.");
    });

    it('nets unreadable: the tile reads "—", the line says so, and the not-reached line claims only the push half', async () => {
        server.reach = reachOf({ nets: { state: 'unavailable', checkedAt: iso(NOW) } });
        await open();
        expect(tiles()).toContain('On a LiveKit net ·');
        expect(reach()).toHaveTextContent("Can't read who's on a net right now.");
        expect(reach()).toHaveTextContent("12 have no push device. They'll see it when they open the app or Discord.");
        expect(reach()).not.toHaveTextContent("aren't on a net");
    });

    it('a partial net read is not a count either', async () => {
        server.reach = reachOf({ nets: { state: 'live', people: 9, complete: false, asOf: iso(NOW) } });
        await open();
        expect(tiles()).toContain('On a LiveKit net ·');
        expect(reach()).toHaveTextContent("Can't read who's on a net right now.");
    });

    it('the transport gaps are said, and a transport that is not there has no tile', async () => {
        server.reach = reachOf({ push: { people: 0, devices: 0, configured: false }, discord: { state: 'not_set' }, nets: { state: 'not_configured' } });
        await open();
        expect(tiles()).toEqual([]);
        expect(reach()).toHaveTextContent("Push isn't set up on this server.");
        expect(reach()).toHaveTextContent("Discord isn't set up for emergency messages.");
        expect(screen.queryByLabelText('Ping')).toBeNull();
    });

    it('Discord is promised to the not reached only where the message is posted there (never beside "Discord isn\'t set up")', async () => {
        for (const discord of [{ state: 'not_set' }, { state: 'no_bot' }] as const) {
            server.reach = reachOf({ discord });
            await open();
            expect(reach()).toHaveTextContent("12 have no push device and aren't on a net. They'll see it when they open the app.");
            expect(reach()).not.toHaveTextContent('open the app or Discord');
            expect(reach()).toHaveTextContent("Discord isn't set up for emergency messages.");
            cleanup();
        }
    });

    it('three in the last hour is said, and never blocks the send', async () => {
        server.reach = reachOf({ sentLastHour: 3 });
        await open();
        expect(reach()).toHaveTextContent('3 sent in the last hour.');
        type('Abort the operation.');
        expect(sendButton()).not.toBeDisabled();
        server.reach = reachOf({ sentLastHour: 2 });
        cleanup();
        await open();
        expect(reach()).not.toHaveTextContent('sent in the last hour');
    });

    it('past the 10,000-person limit, the rest are counted and said', async () => {
        server.reach = reachOf({ recipients: 10_000, overCap: 1_250 });
        await open();
        expect(reach()).toHaveTextContent('10,000 people');
        expect(reach()).toHaveTextContent("1,250 more are over the 10,000-person limit and won't get it.");
    });

    it('a failed count never blocks the send: the warning, Count again, and a working Send', async () => {
        server.reach = refusal(503, 'Unavailable');
        await open();
        expect(screen.getByText("Couldn't count who this reaches.")).toBeInTheDocument();
        expect(screen.getByText('It still goes to everyone who gets emergency messages.')).toBeInTheDocument();
        type('Medical, all hands. Bay 3.');
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
        await flush();
        expect(server.sends().map((s) => s.action)).toEqual(['broadcast:eam']);
        expect(screen.getByTestId('delivery-panel')).toBeInTheDocument();
    });

    it('Count again asks again, and a count that lands replaces the warning', async () => {
        server.reach = refusal(503, 'Unavailable');
        await open();
        server.reach = reachOf();
        fireEvent.click(screen.getByRole('button', { name: 'Count again' }));
        await flush();
        expect(server.reads()).toBe(2);
        expect(reach()).toHaveTextContent('41 people');
        expect(screen.queryByText("Couldn't count who this reaches.")).toBeNull();
    });

    it('"Count again" goes as the count is asked for: focus moves to the count, and stays there when it lands', async () => {
        server.reach = refusal(503, 'Unavailable');
        await open();
        server.reach = reachOf();
        const again = screen.getByRole('button', { name: 'Count again' });
        again.focus();
        fireEvent.click(again);
        expect(document.activeElement).toBe(screen.getByTestId('eam-reach-area'));
        await flush();
        expect(reach()).toHaveTextContent('41 people');
        expect(document.activeElement).toBe(screen.getByTestId('eam-reach-area'));
    });

    it('while still counting, Send is there', async () => {
        server.reach = 'pending';
        await open();
        // The wait is the kit's skeleton, drawn after its delay.
        await advance(SKELETON_DELAY_MS);
        expect(screen.getByRole('status', { name: 'Counting who this reaches' })).toBeInTheDocument();
        type('Hostile contact at the gate.');
        expect(screen.getByRole('button', { name: 'Send' })).not.toBeDisabled();
    });

    it('an answer that is not a reach is a failure, never a zero', async () => {
        server.reach = { recipients: 'lots' } as unknown as EamReach;
        await open();
        expect(screen.getByText("Couldn't count who this reaches.")).toBeInTheDocument();
        expect(screen.queryByText(/Nobody|0 people/)).toBeNull();
    });

    it('re-counts when the realtime layer says an emergency message changed', async () => {
        await open();
        expect(server.reads()).toBe(1);
        act(() => { window.dispatchEvent(new CustomEvent('app:realtime:eam-update', { detail: { eamId: uuid(1), rev: 1 } })); });
        await advance(1_000);
        expect(server.reads()).toBe(2);
    });

    it('a re-count that fails in the background keeps the count on screen (it was true a moment ago)', async () => {
        await open();
        server.reach = refusal(503, 'Unavailable');
        act(() => { window.dispatchEvent(new CustomEvent('app:realtime:eam-update', { detail: { eamId: uuid(1), rev: 1 } })); });
        await advance(1_000);
        expect(server.reads()).toBe(2);
        expect(reach()).toHaveTextContent('41 people');
        expect(screen.queryByText("Couldn't count who this reaches.")).toBeNull();
    });
});

describe('sending', () => {
    it('the payload is the normalised words, the chosen ping and a uuid request id; then who didn\'t get it', async () => {
        await open();
        type('  Abort   the operation.  Now. ');
        fireEvent.change(screen.getByLabelText('Ping'), { target: { value: 'everyone' } });
        fireEvent.click(sendButton());
        await flush();
        const [send] = server.sends();
        expect(send.action).toBe('broadcast:eam');
        expect(send.payload.body).toBe('Abort the operation. Now.');
        expect(send.payload.pingTarget).toBe('everyone');
        expect(send.payload.requestId).toMatch(EAM_ID_RE);
        expect(send.payload).not.toHaveProperty('eamId');
        // The composer becomes "Who didn't get it" for the message the server named.
        expect(screen.getByRole('dialog', { name: 'Sent to 41 people' })).toBeInTheDocument();
        expect(screen.getByTestId('delivery-panel')).toHaveAttribute('data-eam', uuid(901));
        // Inside the dialog people are named, not linked: a link would change the view behind it.
        expect(screen.getByTestId('delivery-panel')).toHaveAttribute('data-person-link', 'none');
        expect(document.activeElement).toBe(within(screen.getByTestId('delivery-panel')).getByRole('heading'));
        expect(h.refresh).toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Done' }));
        expect(onClose).toHaveBeenCalled();
    });

    it('an answer that names no message sends the sender to Broadcasts by the group the sidebar holds it in', async () => {
        h.rpc = async (action, payload) => {
            const answer = await server.rpc(action, payload);
            return action === 'broadcast:eam' ? { ...(answer as Record<string, unknown>), eamId: undefined } : answer;
        };
        await open();
        type('Abort the operation.');
        fireEvent.click(sendButton());
        await flush();
        expect(screen.queryByTestId('delivery-panel')).toBeNull();
        const group = NAV_GROUPS.find((g) => g.items.some((i) => i.view === 'broadcasts'));
        expect(group).toBeDefined();
        expect(within(screen.getByRole('dialog', { name: 'Sent to 41 people' })).getByText(`Find it in ${group?.label} › Broadcasts.`)).toBeInTheDocument();
    });

    it('once sent, the count is off the screen and is not read again', async () => {
        await open();
        type('Abort the operation.');
        fireEvent.click(sendButton());
        await flush();
        const reads = server.reads();
        act(() => { window.dispatchEvent(new CustomEvent('app:realtime:eam-update', { detail: { eamId: uuid(901), rev: 1 } })); });
        await advance(5_000);
        expect(server.reads()).toBe(reads);
    });

    it('the ping offers @here, @everyone, the synced roles and No ping, opening on the role set on the Discord page', async () => {
        h.discordConfig = { eamChannelId: '123456789012345678', eamPingRoleId: '223456789012345678' };
        await open();
        const ping = screen.getByLabelText('Ping') as HTMLSelectElement;
        expect(Array.from(ping.options).map((o) => o.textContent)).toEqual(['@here', '@everyone', '@Wing leads', 'No ping']);
        expect(ping.value).toBe('223456789012345678');
    });

    it('a configured role this viewer cannot name is still the default, said plainly', async () => {
        h.discordConfig = { eamChannelId: '123456789012345678', eamPingRoleId: '323456789012345678' };
        h.roles = [];
        await open();
        const ping = screen.getByLabelText('Ping') as HTMLSelectElement;
        expect(ping.value).toBe('323456789012345678');
        // The console page that sets it, named the way the console names it.
        expect(ping.selectedOptions[0].textContent).toBe('Default from Admin console › Connections › Discord');
    });

    it('no Discord: no ping control, and no ping sent', async () => {
        server.reach = reachOf({ discord: { state: 'not_set' } });
        await open();
        expect(screen.queryByLabelText('Ping')).toBeNull();
        type('Abort the operation.');
        fireEvent.click(sendButton());
        await flush();
        expect(server.sends()[0].payload).not.toHaveProperty('pingTarget');
    });

    it('an empty message cannot be sent', async () => {
        await open();
        expect(sendButton()).toBeDisabled();
        type('   ');
        expect(sendButton()).toBeDisabled();
    });

    it('a 5xx or a dropped connection says "Not sent. Try again."; the retry is the SAME request (a replay, never a second send)', async () => {
        server.failures = [Object.assign(new Error('RPC action broadcast:eam failed — HTTP 502'), { status: 502 }), new TypeError('Failed to fetch')];
        await open();
        type('Break off and RTB.');
        fireEvent.click(sendButton());
        await flush();
        expect(screen.getByRole('alert')).toHaveTextContent('Not sent. Try again.');
        expect(field().value).toBe('Break off and RTB.');
        fireEvent.click(sendButton());
        await flush();
        expect(screen.getByRole('alert')).toHaveTextContent('Not sent. Try again.');
        fireEvent.click(sendButton());
        await flush();
        const ids = server.sends().map((s) => s.payload.requestId);
        expect(ids).toHaveLength(3);
        expect(new Set(ids).size).toBe(1);
        expect(screen.getByTestId('delivery-panel')).toBeInTheDocument();
    });

    it('changed words are a new request', async () => {
        server.failures = [Object.assign(new Error('HTTP 500'), { status: 500 })];
        await open();
        type('Break off and RTB.');
        fireEvent.click(sendButton());
        await flush();
        type('Break off and RTB. Olisar.');
        fireEvent.click(sendButton());
        await flush();
        const [a, b] = server.sends().map((s) => s.payload.requestId);
        expect(a).not.toBe(b);
    });

    it('a refusal is the server\'s own words, and the message stays for the sender', async () => {
        server.failures = [refusal(503, "Couldn't work out who gets it. Nothing was sent.", 'EAM_AUDIENCE_UNREADABLE')];
        await open();
        type('Abort the operation.');
        fireEvent.click(sendButton());
        await flush();
        expect(screen.getByRole('alert')).toHaveTextContent("Couldn't work out who gets it. Nothing was sent.");
        expect(screen.getByRole('alert')).not.toHaveTextContent('ref:');
        cleanup();
        server.failures = [refusal(403, 'You can\'t send emergency messages.')];
        await open();
        type('Abort the operation.');
        fireEvent.click(sendButton());
        await flush();
        expect(screen.getByRole('alert')).toHaveTextContent("You can't send emergency messages.");
    });

    it('a server error\'s own text is not a refusal: an opaque 500 still reads "Not sent. Try again."', async () => {
        server.failures = [Object.assign(new Error('Internal error (ref: r1)'), { status: 500, body: { message: 'Internal error', requestId: 'r1' } })];
        await open();
        type('Abort the operation.');
        fireEvent.click(sendButton());
        await flush();
        expect(screen.getByRole('alert')).toHaveTextContent('Not sent. Try again.');
        expect(screen.getByRole('alert')).not.toHaveTextContent('Internal error');
    });

    it('two clicks in the same instant still send once', async () => {
        await open();
        type('Medical, all hands.');
        const button = sendButton();
        act(() => {
            button.click();
            button.click();
        });
        await flush();
        expect(server.sends()).toHaveLength(1);
    });

    it('two clicks send once: while it is out, the button says so and holds', async () => {
        await open();
        type('Medical, all hands.');
        const button = sendButton();
        fireEvent.click(button);
        expect(button).toHaveTextContent('Sending…');
        expect(button).toBeDisabled();
        fireEvent.click(button);
        await flush();
        expect(server.sends()).toHaveLength(1);
    });
});

describe('the update of a message still inside its ten minutes', () => {
    const sentAt = NOW - 5 * 60_000;

    it('is said before sending, counts that message\'s people, and offers no ping; it goes when the ten minutes pass', async () => {
        server.reach = reachOf({ live: { eamId: uuid(1), sentAt: iso(sentAt), sender: { id: 7, name: 'Kael Drexler' }, headline: 'Break off and RTB.', recipients: 38 } });
        await open();
        expect(reach()).toHaveTextContent(`Updates the ${hhmm(sentAt)} message. No new push.`);
        expect(reach()).toHaveTextContent('38 people');
        expect(tiles()).toEqual([]);
        expect(screen.queryByLabelText('Ping')).toBeNull();
        expect(sendButton()).toHaveTextContent('Send to 38');
        await advance(5 * 60_000 + 15_000);
        expect(reach()).not.toHaveTextContent('Updates the');
        expect(reach()).toHaveTextContent('41 people');
    });

    it('the update line goes the moment the ten minutes end, never a tick after: a send then is a new message that rings everyone', async () => {
        // The window ends 307 s after opening: between two of the clock's 15 s steps.
        const firstSent = NOW - 5 * 60_000 + 7_000;
        server.reach = reachOf({ live: { eamId: uuid(1), sentAt: iso(firstSent), sender: { id: 7, name: 'Kael Drexler' }, headline: 'Break off and RTB.', recipients: 38 } });
        await open();
        await advance(306_000);
        expect(reach()).toHaveTextContent('No new push.');
        expect(sendButton()).toHaveTextContent('Send to 38');
        await advance(1_000);
        expect(reach()).not.toHaveTextContent('No new push.');
        expect(reach()).toHaveTextContent('41 people');
        expect(sendButton()).toHaveTextContent('Send to 41');
    });

    it("names the message by the EAM's own clock: 24-hour in the viewer's zone, whatever date format they chose (the band's clock)", async () => {
        h.prefs = { timezone: 'America/Chicago', dateFormat: 'compact_12h' };
        server.reach = reachOf({ live: { eamId: uuid(1), sentAt: iso(sentAt), sender: { id: 7, name: 'Kael Drexler' }, headline: 'Break off and RTB.', recipients: 38 } });
        await open();
        expect(reach()).toHaveTextContent('Updates the 14:55 message. No new push.');
        expect(reach()).not.toHaveTextContent(/\d{1,2}:\d{2}\s?[ap]m/i);
    });

    it('a message the member has seen stood down is never the update target', async () => {
        server.reach = reachOf({ live: { eamId: uuid(1), sentAt: iso(sentAt), sender: { id: 7, name: 'Kael Drexler' }, headline: 'x.', recipients: 38 } });
        h.live = [liveEam(1, { sentAt: iso(sentAt), stoodDown: { at: iso(NOW - 60_000), by: { id: 9, name: 'Ines Park' }, rev: 2 } })];
        await open();
        expect(reach()).not.toHaveTextContent('Updates the');
        expect(reach()).toHaveTextContent('41 people');
    });

    it('before the count lands, the member\'s own live message stands in', async () => {
        server.reach = 'pending';
        h.live = [liveEam(1, { sentAt: iso(sentAt), acks: { count: 2, of: 17 } })];
        await open();
        expect(reach()).toHaveTextContent(`Updates the ${hhmm(sentAt)} message. No new push.`);
        expect(reach()).toHaveTextContent('17 people');
    });

    it('the server decides: a merge answer reads "Updated for {n} people"', async () => {
        server.merged = true;
        server.reach = reachOf({ live: { eamId: uuid(1), sentAt: iso(sentAt), sender: { id: 7, name: 'Kael Drexler' }, headline: 'x.', recipients: 38 } });
        await open();
        type('Break off and RTB. Second wave.');
        fireEvent.click(sendButton());
        await flush();
        expect(screen.getByRole('dialog', { name: 'Updated for 41 people' })).toBeInTheDocument();
    });
});

describe('the stand-down: chosen, never read from the words', () => {
    const sentAt = NOW - 40 * 60_000;

    it('the chip shows only while a message is live', async () => {
        h.live = [liveEam(1, { sentAt: iso(sentAt), live: false })];
        await open();
        expect(screen.queryByRole('button', { name: 'Stand down' })).toBeNull();
        cleanup();
        // Past the three hours after its last line, it is not live on this tab's clock either.
        h.live = [liveEam(1, { sentAt: iso(NOW - 4 * 3_600_000) })];
        await open();
        expect(screen.queryByRole('button', { name: 'Stand down' })).toBeNull();
        cleanup();
        h.live = [liveEam(1, { sentAt: iso(sentAt), stoodDown: { at: iso(NOW - 60_000), by: { id: 9, name: 'Ines Park' }, rev: 2 } })];
        await open();
        expect(screen.queryByRole('button', { name: 'Stand down' })).toBeNull();
        cleanup();
        h.live = [liveEam(1, { sentAt: iso(sentAt) })];
        await open();
        expect(chip('Stand down')).toHaveAttribute('aria-pressed', 'false');
    });

    it('a sender with no row on the org\'s live message still gets the chip, from the org\'s list, and stands it down', async () => {
        // Promoted, joined or over the cap after the send: nothing live of their own.
        h.live = [];
        const target = { eamId: uuid(5), sentAt: iso(sentAt), updatedAt: iso(sentAt), headline: 'False alarm at the gate.', recipients: 41 };
        server.reach = reachOf({ standDown: [target] });
        await open();
        fireEvent.click(chip('Stand down'));
        expect(reach()).toHaveTextContent(`Stands down the ${hhmm(sentAt)} message for the same 41 people.`);
        fireEvent.click(sendButton());
        await flush();
        expect(server.sends()[0]).toMatchObject({ action: 'broadcast:eam_stand_down', payload: { eamId: uuid(5) } });
        cleanup();
        // The org's list is held to the same live window, and a thread this tab saw stood down is never offered.
        server.reach = reachOf({ standDown: [{ ...target, updatedAt: iso(NOW - 4 * 3_600_000) }] });
        await open();
        expect(screen.queryByRole('button', { name: 'Stand down' })).toBeNull();
        cleanup();
        h.live = [liveEam(5, { sentAt: iso(sentAt), stoodDown: { at: iso(NOW - 60_000), by: { id: 9, name: 'Ines Park' }, rev: 2 } })];
        server.reach = reachOf({ standDown: [target] });
        await open();
        expect(screen.queryByRole('button', { name: 'Stand down' })).toBeNull();
    });

    it('a reach whose stand-down list is not a list is unreadable, never a guess', async () => {
        server.reach = { ...reachOf(), standDown: 'nope' } as unknown as EamReach;
        await open();
        expect(screen.getByText("Couldn't count who this reaches.")).toBeInTheDocument();
    });

    it('pressed: the words, the line, and broadcast:eam_stand_down on that message — never broadcast:eam', async () => {
        h.live = [liveEam(1, { sentAt: iso(sentAt) })];
        await open();
        fireEvent.click(chip('Stand down'));
        expect(chip('Stand down')).toHaveAttribute('aria-pressed', 'true');
        expect(field().value).toBe('Stand down. ');
        expect(reach()).toHaveTextContent(`Stands down the ${hhmm(sentAt)} message for the same 41 people.`);
        expect(screen.queryByLabelText('Ping')).toBeNull();
        type('Stand down. Threat cleared.');
        fireEvent.click(sendButton());
        await flush();
        expect(server.sends()).toHaveLength(1);
        expect(server.sends()[0]).toMatchObject({ action: 'broadcast:eam_stand_down', payload: { eamId: uuid(1), body: 'Stand down. Threat cleared.' } });
        expect(server.sends()[0].payload.requestId).toMatch(EAM_ID_RE);
        expect(screen.getByRole('dialog', { name: 'Stood down for 41 people' })).toBeInTheDocument();
        expect(screen.getByTestId('delivery-panel')).toHaveAttribute('data-eam', uuid(1));
    });

    it('the words alone are a new message: "Stand down." typed without the chip goes to broadcast:eam', async () => {
        h.live = [liveEam(1, { sentAt: iso(sentAt) })];
        await open();
        type('Stand down. All clear.');
        expect(chip('Stand down')).toHaveAttribute('aria-pressed', 'false');
        fireEvent.click(sendButton());
        await flush();
        expect(server.sends().map((s) => s.action)).toEqual(['broadcast:eam']);
    });

    it('pressed again, it is a new message again; another template also leaves it', async () => {
        h.live = [liveEam(1, { sentAt: iso(sentAt) })];
        await open();
        fireEvent.click(chip('Stand down'));
        fireEvent.click(chip('Stand down'));
        expect(chip('Stand down')).toHaveAttribute('aria-pressed', 'false');
        expect(reach()).not.toHaveTextContent('Stands down');
        fireEvent.click(chip('Stand down'));
        fireEvent.click(chip('Abort the operation'));
        expect(chip('Stand down')).toHaveAttribute('aria-pressed', 'false');
        expect(field().value).toBe('Abort the operation. ');
    });

    it('two live messages: the newest by default, and the sender picks', async () => {
        const older = NOW - 90 * 60_000;
        h.live = [liveEam(1, { sentAt: iso(older), acks: { count: 1, of: 12 } }), liveEam(2, { sentAt: iso(sentAt) })];
        await open();
        fireEvent.click(chip('Stand down'));
        const pick = screen.getByLabelText('Message to stand down') as HTMLSelectElement;
        expect(Array.from(pick.options).map((o) => o.textContent)).toEqual([`${hhmm(sentAt)} · Message 2.`, `${hhmm(older)} · Message 1.`]);
        expect(pick.value).toBe(uuid(2));
        fireEvent.change(pick, { target: { value: uuid(1) } });
        expect(reach()).toHaveTextContent(`Stands down the ${hhmm(older)} message for the same 12 people.`);
        fireEvent.click(sendButton());
        await flush();
        expect(server.sends()[0].payload.eamId).toBe(uuid(1));
    });

    it('opened from a message\'s band: that message, even when a newer one is live', async () => {
        h.live = [liveEam(1, { sentAt: iso(NOW - 90 * 60_000) }), liveEam(2, { sentAt: iso(sentAt) })];
        await open({ template: 'stand_down', eamId: uuid(1) });
        expect(chip('Stand down')).toHaveAttribute('aria-pressed', 'true');
        expect(field().value).toBe('Stand down. ');
        expect((screen.getByLabelText('Message to stand down') as HTMLSelectElement).value).toBe(uuid(1));
    });

    it('a message that stopped being live is never swapped for another: nothing to send, and it says so', async () => {
        h.live = [liveEam(2, { sentAt: iso(sentAt) })];
        await open({ template: 'stand_down', eamId: uuid(1) });
        expect(screen.getByText('That message is no longer live.')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^Send/ })).toBeNull();
    });

    it('…and when another is live, the sender is offered it to pick; nothing goes until they do', async () => {
        h.live = [liveEam(2, { sentAt: iso(sentAt) })];
        await open({ template: 'stand_down', eamId: uuid(1) });
        const pick = screen.getByLabelText('Message to stand down') as HTMLSelectElement;
        expect(pick.value).toBe('');
        expect(Array.from(pick.options).map((o) => [o.textContent, o.disabled])).toEqual([
            ['Pick a live message', true],
            [`${hhmm(sentAt)} · Message 2.`, false],
        ]);
        fireEvent.change(pick, { target: { value: uuid(2) } });
        expect(screen.queryByText('That message is no longer live.')).toBeNull();
        expect(reach()).toHaveTextContent(`Stands down the ${hhmm(sentAt)} message for the same 41 people.`);
        fireEvent.click(sendButton());
        await flush();
        expect(server.sends()[0]).toMatchObject({ action: 'broadcast:eam_stand_down', payload: { eamId: uuid(2) } });
    });

    it('pressing Stand down afresh names the newest live message, whatever the composer was opened on', async () => {
        h.live = [liveEam(2, { sentAt: iso(sentAt) })];
        await open({ template: 'stand_down', eamId: uuid(1) });
        fireEvent.click(chip('Stand down'));
        fireEvent.click(chip('Stand down'));
        expect(screen.queryByText('That message is no longer live.')).toBeNull();
        expect(reach()).toHaveTextContent(`Stands down the ${hhmm(sentAt)} message for the same 41 people.`);
        // One live message and it is the target: no picker to answer.
        expect(screen.queryByLabelText('Message to stand down')).toBeNull();
    });

    it('its count unknown: "for the same people", and the send is still there', async () => {
        h.live = [liveEam(1, { sentAt: iso(sentAt), acks: null })];
        await open();
        fireEvent.click(chip('Stand down'));
        expect(screen.getByText(`Stands down the ${hhmm(sentAt)} message for the same people.`)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Send' })).not.toBeDisabled();
    });
});

// A send from a live joint operation also reaches its allied guests; the count holds them, honestly.
describe("from a live operation, the count holds its allied guests", () => {
    const OPID = uuid(4242);

    it('asks with the operation, adds the guests to the figure and says so in a line', async () => {
        server.reach = reachOf({ recipients: 41, guests: 3 });
        await open({ operationId: OPID });
        expect(server.calls.find((c) => c.action === 'broadcast:eam_reach')?.payload).toEqual({ operationId: OPID });
        type('Hostiles at the station');
        expect(sendButton()).toHaveAccessibleName('Send to 44');
        expect(screen.getByTestId('eam-reach-notes')).toHaveTextContent('Includes 3 allied guests seated on this operation.');
    });

    it("guests that could not be counted are said, never added as 0 or left out silently", async () => {
        server.reach = reachOf({ recipients: 41, guests: 'unavailable' });
        await open({ operationId: OPID });
        type('Hostiles at the station');
        expect(sendButton()).toHaveAccessibleName('Send to 41');
        expect(screen.getByTestId('eam-reach-notes')).toHaveTextContent("Couldn't count the allied guests on this operation.");
    });

    it('no operation, no guests: the reach is asked bare and no guest line is drawn', async () => {
        server.reach = reachOf({ recipients: 41 });
        await open();
        expect(server.calls.find((c) => c.action === 'broadcast:eam_reach')?.payload).toEqual({});
        expect(screen.getByTestId('eam-reach-notes')).not.toHaveTextContent(/allied guest/);
    });
});

// A thread this sender reads as an allied guest of another org's joint operation is never theirs to update or stand down.
describe("a thread read as an allied guest is not this sender's", () => {
    it('offers no Stand down for it, and a send is never said to update it', async () => {
        h.live = [liveEam(1, { guest: true, acks: null, you: { ackedRev: null, sender: false }, sentAt: iso(NOW - 2 * 60_000), updatedAt: iso(NOW - 2 * 60_000) })];
        server.reach = new Error('down');
        await open();
        type('Hostiles at the station');
        expect(screen.queryByRole('button', { name: 'Stand down' })).toBeNull();
        expect(screen.queryByText(/Updates the/)).toBeNull();
    });
});
