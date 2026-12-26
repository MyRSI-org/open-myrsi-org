import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react';
import type { LiveEam, EamLine } from '../types';

// =============================================================================
// The pinned band and the message card. The band stack renders what the provider says is live,
// so the provider is replaced by a value here (its own rules are tests/eamContext.test.tsx); the
// band's rules are pinned against it.
//   - one band per live message not on the takeover, newest first: "EAM · {HH:MM} · {Sender}",
//     the headline, and More for the rest;
//   - Acknowledged for a member who did (never on the sender's own), Acknowledge for one still owed;
//   - "Updated {HH:MM}" and "Stood down by {Name} at {HH:MM}";
//   - a holder who may open Broadcasts gets "Who didn't get it" and "Stand down" (gone once stood
//     down); nobody else does — hidden, never disabled;
//   - Hide folds a band to a chip until its next revision; ONE band, its "+{n} more" opening the others in
//     place.
//   - a read that failed, and an acknowledgement that did not land, are SAID, with Try again;
//   - a Client (an inactive provider) renders nothing at all.
// =============================================================================

const A = '0f1e2d3c-4b5a-4c6d-8e7f-9a0b1c2d3e4f';
const B = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const C = '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e';
const T0 = Date.parse('2026-10-02T20:14:02.000Z');
const iso = (ms: number) => new Date(ms).toISOString();
let n = 0;
const lineId = () => `aaaaaaaa-0000-4000-8000-${String(++n).padStart(12, '0')}`;
const line = (over: Partial<EamLine> = {}): EamLine => ({
    id: lineId(), kind: 'send', rev: 1, body: 'Break off and RTB. All wings to Port Olisar.', templateKey: 'rtb',
    sender: { id: 2, name: 'Kael Drexler' }, at: iso(T0), ...over,
});
const thread = (over: Partial<LiveEam> = {}, lines?: EamLine[]): LiveEam => ({
    id: A, rev: 1, sentAt: iso(T0), updatedAt: iso(T0), live: true, lines: lines ?? [line()], stoodDown: null,
    you: { ackedRev: 1, sender: false }, acks: { count: 23, of: 41 }, ...over,
});

const h = vi.hoisted(() => ({
    eam: null as unknown,
    viewEam: vi.fn(),
    perms: new Set<string>(),
    isClient: false,
}));

vi.mock('../contexts/EamContext', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../contexts/EamContext')>()),
    useEam: () => h.eam,
    useViewEam: () => h.viewEam,
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 7, timezone: 'UTC', dateFormat: 'iso_24h' }, hasPermission: (p: string) => h.perms.has(p) }),
}));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: (p: string) => h.perms.has(p), isClient: h.isClient, features: {}, governmentsEnabled: false }),
}));

const EamBandStack = (await import('../components/eam/EamBandStack')).default;
const { EAM_BAND_WASH, EAM_PILL_WASH } = await import('../components/eam/EamBand');
const { default: EamMessageCard, EamMessageCardView } = await import('../components/eam/EamMessageCard');

const actions = { ack: vi.fn(async () => undefined), retryAck: vi.fn(), refresh: vi.fn(async () => undefined) };
function provide(over: Record<string, unknown> = {}) {
    h.eam = {
        active: true, live: [], takeover: null, unavailable: false, toneState: 'off', ackState: {}, card: null, now: T0 + 5_000,
        silence: vi.fn(), noteTakeover: vi.fn(), openCard: vi.fn(), closeCard: vi.fn(), lookup: vi.fn(),
        ...actions, ...over,
    };
}
const onStandDown = vi.fn();
const stack = () => render(<EamBandStack onStandDown={onStandDown} />);
const bands = () => screen.queryAllByTestId('eam-band');
/** Open the others under the first band ("+{n} more"), when there are others and they are closed. */
const openAll = () => {
    const more = screen.queryByTestId('eam-band-more');
    if (more && more.getAttribute('aria-expanded') === 'false') fireEvent.click(more);
};

beforeEach(() => {
    h.perms = new Set(['user:receive:eam']);
    h.isClient = false;
    h.viewEam.mockReset();
    onStandDown.mockReset();
    for (const fn of Object.values(actions)) fn.mockClear();
    provide();
});
afterEach(cleanup);

describe('what the stack draws', () => {
    it('nothing for a Client (an inactive provider), and nothing when nothing is live and the read was fine', () => {
        provide({ active: false, live: [thread()] });
        stack();
        expect(screen.queryByTestId('eam-band-stack')).toBeNull();
        cleanup();
        provide({ live: [] });
        stack();
        expect(screen.queryByTestId('eam-band-stack')).toBeNull();
    });

    it('ONE band for the live messages not on the takeover: the newest, with "+{n} more" for the rest, in a region named for what it is', () => {
        const older = thread({ id: B, sentAt: iso(T0 - 600_000) }, [line({ body: 'Hostile contact at Daymar.', at: iso(T0 - 600_000) })]);
        // The takeover's thread is the newest: it is the one the screen is already showing in full.
        const onTakeover = thread({ id: C, sentAt: iso(T0 + 60_000), you: { ackedRev: null, sender: false } });
        provide({ live: [onTakeover, thread(), older], takeover: onTakeover });
        stack();
        expect(screen.getByRole('region', { name: 'Emergency messages' })).toBeInTheDocument();
        expect(bands().map((b) => b.getAttribute('data-eam-id'))).toEqual([A]);
        const more = screen.getByTestId('eam-band-more');
        expect(bands()[0]).toContainElement(more);
        expect(more).toHaveAccessibleName('+1 more');
        expect(more).toHaveAttribute('aria-expanded', 'false');
        fireEvent.click(more);
        expect(bands().map((b) => b.getAttribute('data-eam-id'))).toEqual([A, B]);
        const first = bands()[0];
        expect(within(first).getByText('EAM')).toBeInTheDocument();
        expect(first).toHaveTextContent('20:14 · Kael Drexler');
        expect(first).toHaveTextContent('Break off and RTB.');
        expect(first).not.toHaveTextContent('All wings to Port Olisar.');
    });

    it('More shows the rest of the words, Less folds them again', () => {
        provide({ live: [thread()] });
        stack();
        const more = screen.getByRole('button', { name: 'More' });
        expect(more).toHaveAttribute('aria-expanded', 'false');
        fireEvent.click(more);
        expect(bands()[0]).toHaveTextContent('All wings to Port Olisar.');
        expect(screen.getByRole('button', { name: 'Less' })).toHaveAttribute('aria-expanded', 'true');
    });

    it('a one-sentence message has no More', () => {
        provide({ live: [thread({}, [line({ body: 'Medical, all hands.' })])] });
        stack();
        expect(screen.queryByRole('button', { name: 'More' })).toBeNull();
    });
});

describe('where each message stands', () => {
    it('Acknowledged for a member who did; nothing for the sender\'s own; Acknowledge for one still owed', () => {
        provide({ live: [
            thread(),
            thread({ id: B, you: { ackedRev: 1, sender: true } }),
            thread({ id: C, you: { ackedRev: null, sender: false } }),
        ] });
        render(<EamBandStack onStandDown={onStandDown} />);
        fireEvent.click(screen.getByRole('button', { name: '+2 more' }));
        const [acked, own, owed] = bands();
        expect(within(acked).getByText('Acknowledged')).toBeInTheDocument();
        expect(within(own).queryByText('Acknowledged')).toBeNull();
        expect(within(owed).queryByText('Acknowledged')).toBeNull();
        fireEvent.click(within(owed).getByRole('button', { name: 'Acknowledge' }));
        expect(actions.ack).toHaveBeenCalledWith(C, 1);
    });

    it('"Updated {HH:MM}" for an update, "Stood down by {Name} at {HH:MM}" for a stand-down', () => {
        provide({ live: [
            thread({ rev: 2, updatedAt: iso(T0 + 120_000) }, [line({ kind: 'update', rev: 2, body: 'Regroup on me.', at: iso(T0 + 120_000) }), line()]),
            thread({ id: B, rev: 2, stoodDown: { at: iso(T0 + 300_000), by: { id: 9, name: 'Tess Aldren' }, rev: 2 }, you: { ackedRev: 2, sender: false } },
                [line({ kind: 'stand_down', rev: 2, body: 'Stand down.', at: iso(T0 + 300_000) }), line()]),
        ] });
        stack();
        openAll();
        const [updated, stood] = bands();
        expect(within(updated).getByTestId('eam-band-updated')).toHaveTextContent(/^Updated 20:16$/);
        expect(updated).toHaveTextContent('Regroup on me.');
        expect(within(stood).getByTestId('eam-band-stood-down')).toHaveTextContent('Stood down by Tess Aldren at 20:19');
        expect(within(stood).queryByTestId('eam-band-updated')).toBeNull();
    });

    it("the first sender's own update on a stood-down thread draws no Updated line: the stand-down's line says the rest", () => {
        provide({ live: [
            thread({ rev: 3, updatedAt: iso(T0 + 300_000), stoodDown: { at: iso(T0 + 300_000), by: { id: 9, name: 'Tess Aldren' }, rev: 3 }, you: { ackedRev: 3, sender: false } }, [
                line({ kind: 'stand_down', rev: 3, body: 'Stand down.', sender: { id: 9, name: 'Tess Aldren' }, at: iso(T0 + 300_000) }),
                line({ kind: 'update', rev: 2, body: 'Regroup on me.', at: iso(T0 + 120_000) }),
                line(),
            ]),
        ] });
        stack();
        openAll();
        const [stood] = bands();
        expect(stood).toHaveTextContent('Regroup on me.');
        expect(within(stood).getByTestId('eam-band-stood-down')).toHaveTextContent('Stood down by Tess Aldren at 20:19');
        expect(within(stood).queryByTestId('eam-band-updated')).toBeNull();
    });

    it('words another holder added name THEM, never only the first sender', () => {
        const ada = { id: 5, name: 'Ada Quinn' };
        const abort = line({ kind: 'update', rev: 2, body: 'Abort the operation. Jump out now.', templateKey: 'abort', sender: ada, at: iso(T0 + 120_000) });
        provide({ live: [
            thread({ rev: 2, updatedAt: iso(T0 + 120_000) }, [abort, line()]),
            // Stood down after Ada's update: the words on screen are still hers, so she is still named.
            thread({ id: B, rev: 3, updatedAt: iso(T0 + 300_000), stoodDown: { at: iso(T0 + 300_000), by: { id: 9, name: 'Tess Aldren' }, rev: 3 }, you: { ackedRev: 3, sender: false } },
                [line({ kind: 'stand_down', rev: 3, body: 'Stand down.', sender: { id: 9, name: 'Tess Aldren' }, at: iso(T0 + 300_000) }), { ...abort, id: lineId() }, line()]),
        ] });
        stack();
        openAll();
        const [updated, stood] = bands();
        expect(updated).toHaveTextContent('20:14 · Kael Drexler');
        expect(updated).toHaveTextContent('Abort the operation.');
        expect(within(updated).getByTestId('eam-band-updated')).toHaveTextContent('Updated by Ada Quinn at 20:16');
        expect(stood).toHaveTextContent('Abort the operation.');
        expect(within(stood).getByTestId('eam-band-updated')).toHaveTextContent('Updated by Ada Quinn at 20:16');
        expect(within(stood).getByTestId('eam-band-stood-down')).toHaveTextContent('Stood down by Tess Aldren at 20:19');
    });
});

describe("a holder's two actions", () => {
    it('a holder who may open Broadcasts gets "Who didn\'t get it" and "Stand down", each for that message', () => {
        h.perms = new Set(['admin:broadcast:eam']);
        provide({ live: [thread()] });
        stack();
        fireEvent.click(screen.getByRole('button', { name: 'Who didn’t get it' }));
        expect(h.viewEam).toHaveBeenCalledWith(A);
        fireEvent.click(screen.getByRole('button', { name: 'Stand down' }));
        expect(onStandDown).toHaveBeenCalledWith(A);
    });

    it('Stand down is gone once it was stood down', () => {
        h.perms = new Set(['admin:broadcast:eam']);
        provide({ live: [thread({ rev: 2, stoodDown: { at: iso(T0), by: { id: 9, name: 'Tess' }, rev: 2 }, you: { ackedRev: 2, sender: false } })] });
        stack();
        expect(screen.getByRole('button', { name: 'Who didn’t get it' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Stand down' })).toBeNull();
    });

    it('nobody else sees them — hidden, never disabled; a Client never, whatever the role holds', () => {
        provide({ live: [thread()] });
        stack();
        expect(screen.queryByRole('button', { name: 'Who didn’t get it' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Stand down' })).toBeNull();
        cleanup();
        h.perms = new Set(['admin:broadcast:eam']);
        h.isClient = true;
        provide({ live: [thread()] });
        stack();
        expect(screen.queryByRole('button', { name: 'Who didn’t get it' })).toBeNull();
    });
});

describe('folding, and more than two', () => {
    it('Hide folds a band to "EAM {HH:MM}"; the chip unfolds it', () => {
        provide({ live: [thread()] });
        stack();
        fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
        expect(bands()).toHaveLength(0);
        const chip = screen.getByTestId('eam-band-chip');
        expect(chip).toHaveTextContent('EAM 20:14');
        // The folded row and its chip wear the band's and the pill's washes at the wash-scale (tests/lightBanners.test.ts
        // proves the pairs on both grounds), never a plain alpha that takes the chip's word under 4.5:1 on light.
        expect(screen.getByTestId('eam-band-folded')).toHaveClass(...EAM_BAND_WASH.split(' '));
        expect(chip).toHaveClass(...EAM_PILL_WASH.split(' '));
        for (const el of [screen.getByTestId('eam-band-folded'), chip]) expect(el.className).not.toMatch(/(^|\s)(hover:)?bg-alert\/\d+(\s|$)/);
        fireEvent.click(chip);
        expect(bands()).toHaveLength(1);
    });

    it('a new revision unfolds a folded band (an update is news)', () => {
        provide({ live: [thread()] });
        const view = stack();
        fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
        expect(bands()).toHaveLength(0);
        provide({ live: [thread({ rev: 2 }, [line({ kind: 'update', rev: 2, body: 'Regroup on me.' }), line()])] });
        view.rerender(<EamBandStack onStandDown={onStandDown} />);
        expect(bands()).toHaveLength(1);
    });

    it('a stood-down message is Dismissed whole: no chip is left, focus goes to the next band or the page (Kestrel 2026-10-03)', () => {
        const stood = (id: string, ackedRev: number) => thread({
            id, rev: 2, stoodDown: { at: iso(T0 + 60_000), by: { id: 9, name: 'Tess Aldren' }, rev: 2 }, you: { ackedRev, sender: false },
        });
        provide({ live: [stood(A, 2), stood(B, 2)] });
        render(<div><EamBandStack onStandDown={onStandDown} /><main data-testid="page">page</main></div>);
        expect(screen.queryByRole('button', { name: 'Hide' })).toBeNull();
        const bandOf = (id: string) => bands().find((b) => b.getAttribute('data-eam-id') === id);
        // The first goes whole; focus moves to the band that took its place.
        const first = within(bandOf(A) as HTMLElement).getByRole('button', { name: 'Dismiss' });
        first.focus();
        fireEvent.click(first);
        expect(bands().map((b) => b.getAttribute('data-eam-id'))).toEqual([B]);
        expect(screen.queryByTestId('eam-band-chip')).toBeNull();
        expect(document.activeElement).toBe(bandOf(B));
        // The last goes whole too, and focus lands on the page, not <body>.
        const last = within(bandOf(B) as HTMLElement).getByRole('button', { name: 'Dismiss' });
        last.focus();
        fireEvent.click(last);
        expect(bands()).toHaveLength(0);
        expect(screen.queryByTestId('eam-band-chip')).toBeNull();
        expect(document.activeElement).toBe(screen.getByTestId('page'));
    });

    it('a message still owed cannot be folded', () => {
        provide({ live: [thread({ you: { ackedRev: null, sender: false } })] });
        stack();
        expect(screen.queryByRole('button', { name: 'Hide' })).toBeNull();
    });

    it('one band, then "+{n} more", which opens the others in place under it and folds them again', () => {
        provide({ live: [thread(), thread({ id: B }), thread({ id: C })] });
        stack();
        expect(bands()).toHaveLength(1);
        const more = screen.getByRole('button', { name: '+2 more' });
        const rest = screen.getByTestId('eam-band-rest');
        expect(more).toHaveAttribute('aria-controls', rest.id);
        fireEvent.click(more);
        expect(bands().map((b) => b.getAttribute('data-eam-id'))).toEqual([A, B, C]);
        expect(within(rest).getAllByTestId('eam-band').map((b) => b.getAttribute('data-eam-id'))).toEqual([B, C]);
        const less = screen.getByRole('button', { name: 'Show less' });
        expect(less).toHaveAttribute('aria-expanded', 'true');
        // Only the first band carries the control.
        expect(screen.getAllByTestId('eam-band-more')).toHaveLength(1);
        fireEvent.click(less);
        expect(bands()).toHaveLength(1);
        expect(screen.getByRole('button', { name: '+2 more' })).toHaveAttribute('aria-expanded', 'false');
    });

    it('a single live message has no "more" control at all', () => {
        provide({ live: [thread()] });
        stack();
        expect(bands()).toHaveLength(1);
        expect(screen.queryByTestId('eam-band-more')).toBeNull();
        expect(screen.queryByTestId('eam-band-rest')).toBeNull();
    });

    it('a control that goes as it acts hands focus to what took its place, never to the page (Hide, the chip, "{n} more")', () => {
        provide({ live: [thread(), thread({ id: B }), thread({ id: C })] });
        stack();
        const bandOf = (id: string) => bands().find((b) => b.getAttribute('data-eam-id') === id);
        // "+{n} more" → the first band that was behind it.
        const more = screen.getByRole('button', { name: '+2 more' });
        more.focus();
        fireEvent.click(more);
        expect(document.activeElement).toBe(bandOf(B));
        // Hide → that message's chip.
        const hide = within(bandOf(A) as HTMLElement).getByRole('button', { name: 'Hide' });
        hide.focus();
        fireEvent.click(hide);
        const chip = screen.getByTestId('eam-band-chip');
        expect(document.activeElement).toBe(chip);
        // The chip → the band it unfolds.
        fireEvent.click(chip);
        expect(document.activeElement).toBe(bandOf(A));
        expect(document.activeElement).not.toBe(document.body);
    });

    it('a chip unfolded behind "{n} more" (newer messages came since it was hidden) is drawn, and focused', () => {
        const X = '3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f';
        const older = (id: string, minutesAgo: number) => thread({ id, sentAt: iso(T0 - minutesAgo * 60_000) });
        provide({ live: [older(A, 30), older(B, 40)] });
        const view = stack();
        openAll();
        fireEvent.click(within(bands()[1]).getByRole('button', { name: 'Hide' }));
        // Two newer messages arrive: B would sort behind "+{n} more".
        provide({ live: [thread({ id: X }), thread({ id: C, sentAt: iso(T0 - 60_000) }), older(A, 30), older(B, 40)] });
        view.rerender(<EamBandStack onStandDown={onStandDown} />);
        fireEvent.click(screen.getByTestId('eam-band-chip'));
        expect(bands().map((b) => b.getAttribute('data-eam-id'))).toContain(B);
        expect(document.activeElement?.getAttribute('data-eam-id')).toBe(B);
    });
});

describe('failures are said', () => {
    it('a read that failed: "Couldn\'t check for emergency messages." with Try again — even with nothing else to show', async () => {
        provide({ live: [], unavailable: true });
        stack();
        expect(screen.getByTestId('eam-unavailable')).toHaveTextContent('Couldn’t check for emergency messages.');
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
        expect(actions.refresh).toHaveBeenCalledTimes(1);
    });

    it("an acknowledgement that did not land is said on its band, and Try again sends it again", () => {
        provide({ live: [thread()], ackState: { [A]: 'failed' } });
        stack();
        const band = bands()[0];
        expect(within(band).getByRole('alert')).toHaveTextContent('Your acknowledgement didn’t reach the server.');
        expect(within(band).queryByText('Acknowledged')).toBeNull();
        fireEvent.click(within(band).getByRole('button', { name: 'Try again' }));
        expect(actions.retryAck).toHaveBeenCalledWith(A);
        // The line (and its button) go once it is sending again: focus stays on the band.
        expect(document.activeElement).toBe(band);
    });
});

describe('the message card', () => {
    const prefs = { timezone: 'UTC', dateFormat: 'iso_24h' };

    it('shows the words, who sent it and when, and where it stands', () => {
        const onClose = vi.fn();
        render(<EamMessageCardView eam={thread({ live: false })} now={T0 + 4 * 3_600_000} prefs={prefs} onClose={onClose} />);
        const card = screen.getByTestId('eam-message-card');
        expect(within(card).getByRole('heading', { name: 'Break off and RTB.' })).toBeInTheDocument();
        expect(card).toHaveTextContent('All wings to Port Olisar.');
        expect(card).toHaveTextContent('Kael Drexler · 2026-10-02 20:14');
        expect(within(card).getByText('Closed')).toBeInTheDocument();
        expect(within(card).getByText('Acknowledged')).toBeInTheDocument();
        fireEvent.click(within(card).getByRole('button', { name: 'Close' }));
        expect(onClose).toHaveBeenCalled();
    });

    it('Live while it is; Stood down with who and when', () => {
        render(<EamMessageCardView eam={thread()} now={T0 + 60_000} prefs={prefs} onClose={vi.fn()} />);
        expect(within(screen.getByTestId('eam-message-card')).getByText('Live')).toBeInTheDocument();
        cleanup();
        render(<EamMessageCardView
            eam={thread({ rev: 2, stoodDown: { at: iso(T0 + 300_000), by: { id: 9, name: 'Tess Aldren' }, rev: 2 } })}
            now={T0 + 360_000}
            prefs={prefs}
            onClose={vi.fn()}
        />);
        const card = screen.getByTestId('eam-message-card');
        expect(within(card).getByText('Stood down')).toBeInTheDocument();
        expect(card).toHaveTextContent('Stood down by Tess Aldren at 20:19');
    });

    it("an update names who wrote it when that is not the first sender; the first sender's own update just says when", () => {
        const update = (sender: { id: number; name: string }) => thread({ rev: 2, updatedAt: iso(T0 + 120_000) }, [
            line({ kind: 'update', rev: 2, body: 'Abort the operation. Jump out now.', templateKey: 'abort', sender, at: iso(T0 + 120_000) }),
            line(),
        ]);
        render(<EamMessageCardView eam={update({ id: 5, name: 'Ada Quinn' })} now={T0 + 180_000} prefs={prefs} onClose={vi.fn()} />);
        let card = screen.getByTestId('eam-message-card');
        expect(within(card).getByRole('heading', { name: 'Abort the operation.' })).toBeInTheDocument();
        expect(card).toHaveTextContent('Kael Drexler · 2026-10-02 20:14');
        expect(within(card).getByTestId('eam-card-updated')).toHaveTextContent('Updated by Ada Quinn at 20:16');
        cleanup();
        render(<EamMessageCardView eam={update({ id: 2, name: 'Kael Drexler' })} now={T0 + 180_000} prefs={prefs} onClose={vi.fn()} />);
        card = screen.getByTestId('eam-message-card');
        expect(within(card).getByTestId('eam-card-updated')).toHaveTextContent(/^Updated 20:16$/);
    });

    it('never over a takeover: a card opened while one is up waits until it is acknowledged, then shows', () => {
        const owed = thread({ id: B, you: { ackedRev: null, sender: false } }, [line({ body: 'Medical, all hands.' })]);
        provide({ card: thread({ live: false }), takeover: owed, live: [owed], now: T0 + 4 * 3_600_000 });
        const view = render(<EamMessageCard />);
        expect(screen.queryByTestId('eam-message-card')).toBeNull();
        provide({ card: thread({ live: false }), takeover: null, live: [], now: T0 + 4 * 3_600_000 });
        view.rerender(<EamMessageCard />);
        expect(within(screen.getByTestId('eam-message-card')).getByRole('heading', { name: 'Break off and RTB.' })).toBeInTheDocument();
    });

    it('a card on a message still live shows it as the provider holds it now (an update since it opened)', () => {
        const opened = thread();
        const now = thread({ rev: 2, updatedAt: iso(T0 + 120_000) }, [line({ kind: 'update', rev: 2, body: 'Regroup on me.', at: iso(T0 + 120_000) }), line()]);
        provide({ card: opened, takeover: null, live: [now], now: T0 + 180_000 });
        render(<EamMessageCard />);
        expect(within(screen.getByTestId('eam-message-card')).getByRole('heading', { name: 'Regroup on me.' })).toBeInTheDocument();
    });

    it('nothing at all with no message', () => {
        render(<EamMessageCardView eam={null} now={T0} prefs={prefs} onClose={vi.fn()} />);
        expect(screen.queryByTestId('eam-message-card')).toBeNull();
    });
});
