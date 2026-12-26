import React, { useState } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { EamTakeoverView } from '../components/eam/EamTakeover';
import type { EamToneState } from '../contexts/EamContext';
import type { EamLine, LiveEam } from '../types';

// =============================================================================
// The takeover. Pinned by driving the real component (the native <dialog> under jsdom's
// showModal stub, tests/setup.ts) with keys, the dialog's own events and the tone states.
//   - a modal alertdialog named by "Emergency action message" and the headline; focus on the
//     PANEL, never on Acknowledge (a keystroke in flight must not acknowledge blind);
//   - Escape acknowledges — once: not a key repeat, not a press that began before it opened —
//     and Escape is the takeover's (default prevented, so the toast host stands down);
//   - the dialog's `cancel` (Android back, the browser's close request) is always prevented and
//     never acknowledges; a close the browser forces anyway re-opens it;
//   - the tone plays once and has no control: no Silence button; its words per state.
//   - "{a} of {n} acknowledged · Esc acknowledges" (the count only when the server could count);
//   - the Updated and Stood down variants; focus goes back where it was when it closes.
// =============================================================================

const A = '0f1e2d3c-4b5a-4c6d-8e7f-9a0b1c2d3e4f';
const B = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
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
    you: { ackedRev: null, sender: false }, acks: { count: 23, of: 41 }, ...over,
});

const onAcknowledge = vi.fn();
const onShown = vi.fn();

function show(eam: LiveEam | null, toneState: EamToneState = 'playing') {
    return render(
        <EamTakeoverView
            eam={eam}
            orgName="Jim's Rescue"
            timezone="UTC"
            toneState={toneState}
            onAcknowledge={onAcknowledge}
            onShown={onShown}
        />,
    );
}

const dialog = () => screen.getByTestId('eam-takeover') as HTMLDialogElement;

beforeEach(() => {
    onAcknowledge.mockReset();
    onShown.mockReset();
});
afterEach(cleanup);

describe('it takes the screen', () => {
    it('opens as a modal alertdialog named by the kicker and the headline, with focus on the panel — never on Acknowledge', () => {
        show(thread());
        const d = dialog();
        expect(d.open).toBe(true);
        expect(d).toHaveAttribute('role', 'alertdialog');
        expect(d).toHaveAccessibleName("Emergency action message Break off and RTB.");
        expect(document.activeElement).toBe(screen.getByTestId('eam-takeover-panel'));
        expect(document.activeElement).not.toBe(screen.getByRole('button', { name: 'Acknowledge' }));
        expect(screen.getByText("Jim's Rescue · Kael Drexler · 20:14:02")).toBeInTheDocument();
        expect(screen.getByText('All wings to Port Olisar.')).toBeInTheDocument();
        expect(onShown).toHaveBeenLastCalledWith(A);
    });

    it('stays mounted and closed with nothing to show', () => {
        show(null);
        expect(dialog().open).toBe(false);
        expect(screen.queryByRole('button', { name: 'Acknowledge' })).toBeNull();
        expect(onShown).not.toHaveBeenCalled();
    });

    it('the button acknowledges the current revision', () => {
        show(thread({ rev: 3, stoodDown: { at: iso(T0 + 300_000), by: { id: 9, name: 'Tess Aldren' }, rev: 3 }, you: { ackedRev: 1, sender: false } }));
        fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' }));
        expect(onAcknowledge).toHaveBeenCalledWith(A, 3);
    });
});

describe('Escape acknowledges, once, and is the takeover\'s', () => {
    it('one press acknowledges, and the key is handled (the toast host stands down)', () => {
        show(thread());
        const notCancelled = fireEvent.keyDown(dialog(), { key: 'Escape' });
        expect(notCancelled).toBe(false);
        expect(onAcknowledge).toHaveBeenCalledTimes(1);
        expect(onAcknowledge).toHaveBeenCalledWith(A, 1);
    });

    it('a key repeat does not acknowledge', () => {
        show(thread());
        fireEvent.keyDown(dialog(), { key: 'Escape', repeat: true });
        fireEvent.keyDown(dialog(), { key: 'Escape', repeat: true });
        expect(onAcknowledge).not.toHaveBeenCalled();
    });

    it('a press that began BEFORE it opened does not acknowledge until that key comes back up', () => {
        const { rerender } = show(null);
        // Escape goes down while nothing is showing (clearing toasts, closing something else)…
        fireEvent.keyDown(window, { key: 'Escape' });
        // …and the takeover opens while it is still held.
        rerender(<EamTakeoverView eam={thread()} orgName="Jim's Rescue" timezone="UTC" toneState="playing" onAcknowledge={onAcknowledge} onShown={onShown} />);
        fireEvent.keyDown(dialog(), { key: 'Escape' });
        expect(onAcknowledge).not.toHaveBeenCalled();
        // Released, then pressed again: that is a deliberate press.
        fireEvent.keyUp(window, { key: 'Escape' });
        fireEvent.keyDown(dialog(), { key: 'Escape' });
        expect(onAcknowledge).toHaveBeenCalledTimes(1);
    });

    it('a press held as it opened is released elsewhere when the window loses focus: the first press back acknowledges', () => {
        const { rerender } = show(null);
        fireEvent.keyDown(window, { key: 'Escape' });
        rerender(<EamTakeoverView eam={thread()} orgName="Jim's Rescue" timezone="UTC" toneState="playing" onAcknowledge={onAcknowledge} onShown={onShown} />);
        // Alt-Tab away while it is held: its keyup lands in another window and never comes here.
        act(() => { window.dispatchEvent(new Event('blur')); });
        fireEvent.keyDown(dialog(), { key: 'Escape' });
        expect(onAcknowledge).toHaveBeenCalledTimes(1);
    });

    it('Escape still acknowledges when the tone stops mid-way: focus stays on the panel', () => {
        function Harness() {
            const [tone, setTone] = useState<EamToneState>('playing');
            return (
                <>
                    <button type="button" onClick={() => setTone('off')}>tone ended</button>
                    <EamTakeoverView eam={thread()} orgName="Org" timezone="UTC" toneState={tone} onAcknowledge={onAcknowledge} onShown={onShown} />
                </>
            );
        }
        render(<Harness />);
        expect(document.activeElement).toBe(screen.getByTestId('eam-takeover-panel'));
        act(() => { fireEvent.click(screen.getByRole('button', { name: 'tone ended', hidden: true })); });
        expect(document.activeElement).toBe(screen.getByTestId('eam-takeover-panel'));
        fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
        expect(onAcknowledge).toHaveBeenCalledTimes(1);
    });

    it('other keys are not acknowledgements', () => {
        show(thread());
        fireEvent.keyDown(dialog(), { key: 'Enter' });
        fireEvent.keyDown(dialog(), { key: ' ' });
        expect(onAcknowledge).not.toHaveBeenCalled();
    });
});

describe('the dialog never closes itself', () => {
    it('its cancel (an Android back gesture, the close request) is always prevented and never acknowledges', () => {
        show(thread());
        const cancel = new Event('cancel', { cancelable: true });
        dialog().dispatchEvent(cancel);
        expect(cancel.defaultPrevented).toBe(true);
        expect(onAcknowledge).not.toHaveBeenCalled();
        expect(dialog().open).toBe(true);
    });

    it('a close the browser forces anyway re-opens it, focus back on the panel', () => {
        show(thread());
        const d = dialog();
        act(() => {
            d.removeAttribute('open');
            d.dispatchEvent(new Event('close'));
        });
        expect(d.open).toBe(true);
        expect(document.activeElement).toBe(screen.getByTestId('eam-takeover-panel'));
        expect(onAcknowledge).not.toHaveBeenCalled();
    });

    it('closes when the thread goes, and gives focus back to what had it', () => {
        function Harness() {
            const [eam, setEam] = useState<LiveEam | null>(null);
            return (
                <>
                    <button type="button" onClick={() => setEam(thread())}>open</button>
                    <button type="button" onClick={() => setEam(null)}>gone</button>
                    <EamTakeoverView eam={eam} orgName="Org" timezone="UTC" toneState="off" onAcknowledge={onAcknowledge} onShown={onShown} />
                </>
            );
        }
        render(<Harness />);
        const opener = screen.getByRole('button', { name: 'open' });
        opener.focus();
        fireEvent.click(opener);
        expect(dialog().open).toBe(true);
        act(() => { fireEvent.click(screen.getByRole('button', { name: 'gone', hidden: true })); });
        expect(dialog().open).toBe(false);
        expect(document.activeElement).toBe(opener);
        expect(onShown).toHaveBeenLastCalledWith(null);
    });

    it('the next thread queued behind takes the panel, focused again', () => {
        const { rerender } = show(thread());
        const panel = screen.getByTestId('eam-takeover-panel');
        panel.blur();
        rerender(<EamTakeoverView eam={thread({ id: B }, [line({ body: 'Medical, all hands.' })])} orgName="Org" timezone="UTC" toneState="off" onAcknowledge={onAcknowledge} onShown={onShown} />);
        expect(screen.getByRole('heading', { name: 'Medical, all hands.' })).toBeInTheDocument();
        expect(document.activeElement).toBe(screen.getByTestId('eam-takeover-panel'));
        expect(onShown).toHaveBeenLastCalledWith(B);
    });
});

describe('the tone', () => {
    it.each([
        ['playing', 'Alert tone playing'],
        ['blocked', 'Your browser blocked the tone'],
        ['failed', 'The tone couldn’t play.'],
    ] as const)('%s reads "%s"', (state, words) => {
        show(thread(), state);
        expect(screen.getByRole('status')).toHaveTextContent(words);
    });

    it('nothing is said while nothing sounds — or before the browser started it', () => {
        for (const state of ['off', 'starting'] as const) {
            show(thread(), state);
            expect(screen.getByRole('status')).toHaveTextContent('');
            expect(screen.queryByTestId('eam-tone')).toBeNull();
            cleanup();
        }
    });

    it('it plays once on its own: there is no Silence control in any state, and Acknowledge is always there', () => {
        for (const state of ['off', 'starting', 'playing', 'blocked', 'failed'] as const) {
            show(thread(), state);
            expect(screen.queryByRole('button', { name: /silence/i }), state).toBeNull();
            expect(screen.queryByText(/silenc/i), state).toBeNull();
            expect(screen.getByRole('button', { name: 'Acknowledge' })).toBeInTheDocument();
            cleanup();
        }
    });
});

describe('the foot line and the live changes', () => {
    it('"{a} of {n} acknowledged · Esc acknowledges", and only the shortcut when the server could not count', () => {
        show(thread());
        expect(screen.getByTestId('eam-takeover-foot')).toHaveTextContent('23 of 41 acknowledged · Esc acknowledges');
        cleanup();
        show(thread({ acks: null }));
        expect(screen.getByTestId('eam-takeover-foot')).toHaveTextContent(/^Esc acknowledges$/);
    });

    it('an update shows its words and "Updated {HH:MM}"', () => {
        show(thread({ rev: 2, updatedAt: iso(T0 + 120_000) }, [
            line({ kind: 'update', rev: 2, body: 'Regroup on me at the Idris.', at: iso(T0 + 120_000) }),
            line(),
        ]));
        expect(screen.getByRole('heading', { name: 'Regroup on me at the Idris.' })).toBeInTheDocument();
        expect(screen.getByTestId('eam-updated')).toHaveTextContent(/^Updated 20:16$/);
    });

    it('an update another holder wrote names them over their words; the meta still names the thread', () => {
        show(thread({ rev: 2, updatedAt: iso(T0 + 120_000) }, [
            line({ kind: 'update', rev: 2, body: 'Abort the operation. Jump out now.', templateKey: 'abort', sender: { id: 5, name: 'Ada Quinn' }, at: iso(T0 + 120_000) }),
            line(),
        ]));
        expect(screen.getByText("Jim's Rescue · Kael Drexler · 20:14:02")).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'Abort the operation.' })).toBeInTheDocument();
        expect(screen.getByTestId('eam-updated')).toHaveTextContent('Updated by Ada Quinn at 20:16');
    });

    it('a stand-down says who and when, keeps what was stood down on screen, and adds what it said beyond the template', () => {
        show(thread(
            { rev: 2, stoodDown: { at: iso(T0 + 300_000), by: { id: 9, name: 'Tess Aldren' }, rev: 2 }, you: { ackedRev: 1, sender: false } },
            [line({ kind: 'stand_down', rev: 2, body: 'Stand down. False alarm.', templateKey: 'stand_down', at: iso(T0 + 300_000) }), line()],
        ));
        expect(screen.getByTestId('eam-stood-down')).toHaveTextContent('Stood down by Tess Aldren at 20:19');
        expect(screen.getByText('False alarm.')).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'Break off and RTB.' })).toBeInTheDocument();
        expect(screen.queryByTestId('eam-updated')).toBeNull();
    });
});

// An allied guest reads another org's message on a joint operation.
describe("an allied guest's takeover", () => {
    it('names the joint operation in place of their own org, and the sender as the server gave it', () => {
        show(thread({ guest: true, acks: null }, [line({ sender: { id: null, name: 'Operation command' } })]));
        expect(dialog()).toHaveTextContent(/Joint operation · Operation command/);
        expect(dialog()).not.toHaveTextContent("Jim's Rescue");
    });

    it("a member's own org's message still names their org", () => {
        show(thread());
        expect(dialog()).toHaveTextContent(/Jim's Rescue · Kael Drexler/);
    });
});
