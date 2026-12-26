import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

// =============================================================================
// The alerts prompt is a kit Banner in the shell's top stack, Turn on alerts and Not now, and Not now holds for 14 days on this
// browser. The v15 banner's permanent dismissal counts as a snooze that starts when it is first read. It is never drawn before
// the browser has said there is no subscription, never while notifications are blocked, and Turn on alerts runs the Settings
// card's own flow (lib/alertsPrompt.ts turnOnThisDevice). Where it sits (in the stack, after the offline strip) and its toast
// are held on the real shell in tests/shellTopStack.test.tsx.
// =============================================================================

const h = vi.hoisted(() => ({
    auth: {
        isPushActive: false,
        subscribeToPush: vi.fn<() => Promise<void>>(),
        checkPushSubscription: vi.fn<() => Promise<boolean>>(),
    },
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => h.auth }));

import AlertsPrompt, { ALERTS_PROMPT_WORDS } from '../components/layout/AlertsPrompt';
import {
    ALERTS_SNOOZE_KEY, ALERTS_SNOOZE_MS, LEGACY_ALERTS_DISMISS_KEY, alertsPromptSnoozed, snoozeAlertsPrompt, turnOnThisDevice,
} from '../lib/alertsPrompt';
import { ALERT_PROBLEM_WORDS } from '../components/views/personnel/settings/settingsModel';

const NOW = Date.parse('2026-11-30T09:00:00Z');
const g = globalThis as unknown as { Notification?: { permission: string }; PushManager?: unknown };

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    localStorage.clear();
    h.auth.isPushActive = false;
    h.auth.subscribeToPush.mockReset().mockResolvedValue(undefined);
    h.auth.checkPushSubscription.mockReset().mockResolvedValue(false);
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: {} });
    g.PushManager = function PushManager() { /* present */ };
    g.Notification = { permission: 'default' };
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker;
    delete g.PushManager;
    delete g.Notification;
});

/** Renders the prompt and lets the subscription read answer. */
async function mount(props: React.ComponentProps<typeof AlertsPrompt> = {}) {
    const r = render(<AlertsPrompt {...props} />);
    await act(async () => { await Promise.resolve(); });
    return r;
}

describe('the alerts prompt', () => {
    it('is a status strip with Turn on alerts and Not now once the browser says there is no subscription', async () => {
        await mount();
        const strip = screen.getByRole('status');
        expect(strip.textContent).toContain(ALERTS_PROMPT_WORDS);
        expect(screen.getByRole('button', { name: 'Turn on alerts' })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Not now' })).toBeTruthy();
        expect(strip.className).not.toMatch(/\bfixed\b/);
    });

    it('draws nothing while the subscription read has not answered', async () => {
        h.auth.checkPushSubscription.mockReturnValue(new Promise<boolean>(() => undefined));
        const { container } = await mount();
        expect(container).toBeEmptyDOMElement();
    });

    it('draws nothing when the subscription read fails: could not tell is not off', async () => {
        h.auth.checkPushSubscription.mockRejectedValue(new Error('no service worker'));
        const { container } = await mount();
        expect(container).toBeEmptyDOMElement();
        expect(h.auth.checkPushSubscription).toHaveBeenCalledTimes(1);
    });

    it('draws nothing when the read answers that this device has alerts on', async () => {
        h.auth.checkPushSubscription.mockResolvedValue(true);
        expect((await mount()).container).toBeEmptyDOMElement();
    });

    it('draws nothing with alerts on, notifications blocked, or no push in the browser', async () => {
        h.auth.isPushActive = true;
        expect((await mount()).container).toBeEmptyDOMElement();
        cleanup();
        h.auth.isPushActive = false;
        g.Notification = { permission: 'denied' };
        expect((await mount()).container).toBeEmptyDOMElement();
        cleanup();
        g.Notification = { permission: 'default' };
        delete g.PushManager;
        expect((await mount()).container).toBeEmptyDOMElement();
    });

    it('alerts turned off in Settings while the shell is open: the snooze that press left is read, so it never asks for them back', async () => {
        h.auth.isPushActive = true;
        const r = await mount();
        // Settings › Alerts, Turn off: the snooze first, then the subscription reads as gone.
        snoozeAlertsPrompt(NOW);
        h.auth.isPushActive = false;
        r.rerender(<AlertsPrompt onTurnedOn={() => undefined} />);
        await act(async () => { await Promise.resolve(); });
        expect(r.container).toBeEmptyDOMElement();
    });

    it('the same after the strip had once read this device as off', async () => {
        const r = await mount();
        expect(screen.getByRole('status')).toBeTruthy();
        h.auth.isPushActive = true;
        r.rerender(<AlertsPrompt onTurnedOn={() => undefined} />);
        snoozeAlertsPrompt(NOW);
        h.auth.isPushActive = false;
        r.rerender(<AlertsPrompt />);
        expect(r.container).toBeEmptyDOMElement();
        await act(async () => { await Promise.resolve(); });
        expect(r.container).toBeEmptyDOMElement();
    });

    it('Not now hides it for 14 days on this browser, then it asks again', async () => {
        await mount();
        fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
        expect(screen.queryByRole('status')).toBeNull();
        expect(Number(localStorage.getItem(ALERTS_SNOOZE_KEY))).toBe(NOW + ALERTS_SNOOZE_MS);
        cleanup();

        vi.setSystemTime(NOW + ALERTS_SNOOZE_MS - 1);
        expect((await mount()).container).toBeEmptyDOMElement();
        cleanup();

        vi.setSystemTime(NOW + ALERTS_SNOOZE_MS);
        await mount();
        expect(screen.getByRole('button', { name: 'Turn on alerts' })).toBeTruthy();
    });

    it("the v15 banner's permanent dismissal becomes a 14-day snooze from the first read", async () => {
        localStorage.setItem(LEGACY_ALERTS_DISMISS_KEY, 'true');
        expect((await mount()).container).toBeEmptyDOMElement();
        expect(localStorage.getItem(LEGACY_ALERTS_DISMISS_KEY)).toBeNull();
        expect(Number(localStorage.getItem(ALERTS_SNOOZE_KEY))).toBe(NOW + ALERTS_SNOOZE_MS);
        cleanup();

        vi.setSystemTime(NOW + ALERTS_SNOOZE_MS);
        await mount();
        expect(screen.getByRole('button', { name: 'Not now' })).toBeTruthy();
    });

    it('with storage refused it still asks, and Not now still hides it for this visit', async () => {
        vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
        await mount();
        fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
        expect(screen.queryByRole('status')).toBeNull();
    });

    it('Turn on alerts subscribes, reads it back, and says so through the shell', async () => {
        const onTurnedOn = vi.fn();
        await mount({ onTurnedOn });
        h.auth.checkPushSubscription.mockResolvedValue(true);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn on alerts' })); });
        expect(h.auth.subscribeToPush).toHaveBeenCalledTimes(1);
        expect(onTurnedOn).toHaveBeenCalledTimes(1);
        expect(screen.queryByTestId('alerts-prompt-failed')).toBeNull();
    });

    it('a device that would not set up says so in the strip; a refusal of the browser question takes it away', async () => {
        const onTurnedOn = vi.fn();
        await mount({ onTurnedOn });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn on alerts' })); });
        expect(screen.getByTestId('alerts-prompt-failed').textContent).toBe(ALERT_PROBLEM_WORDS.failed);
        expect(onTurnedOn).not.toHaveBeenCalled();

        h.auth.subscribeToPush.mockImplementation(async () => {
            g.Notification = { permission: 'denied' };
            throw new Error('Notification permission denied');
        });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn on alerts' })); });
        expect(screen.queryByRole('status')).toBeNull();
    });
});

describe('where focus goes when a press takes the strip away', () => {
    let main: HTMLElement;
    beforeEach(() => {
        main = document.createElement('main');
        main.id = 'main';
        document.body.appendChild(main);
    });
    afterEach(() => { main.remove(); });

    it("Not now hands focus to the page's main content, not the start of the document", async () => {
        await mount();
        const notNow = screen.getByRole('button', { name: 'Not now' });
        notNow.focus();
        fireEvent.click(notNow);
        expect(screen.queryByRole('status')).toBeNull();
        expect(document.activeElement).toBe(main);
    });

    it('Turn on alerts that holds takes the strip away and hands focus to the main content', async () => {
        await mount();
        h.auth.subscribeToPush.mockImplementation(async () => { h.auth.isPushActive = true; });
        h.auth.checkPushSubscription.mockResolvedValue(true);
        const turnOn = screen.getByRole('button', { name: 'Turn on alerts' });
        turnOn.focus();
        await act(async () => { fireEvent.click(turnOn); });
        expect(screen.queryByRole('status')).toBeNull();
        expect(document.activeElement).toBe(main);
    });

    it('a refusal of the browser question takes the strip away and hands focus on too; a failure keeps the strip and its focus', async () => {
        await mount();
        const turnOn = screen.getByRole('button', { name: 'Turn on alerts' });
        turnOn.focus();
        await act(async () => { fireEvent.click(turnOn); });
        expect(screen.getByTestId('alerts-prompt-failed')).toBeTruthy();
        expect(main.contains(document.activeElement)).toBe(false);

        h.auth.subscribeToPush.mockImplementation(async () => {
            g.Notification = { permission: 'denied' };
            throw new Error('Notification permission denied');
        });
        screen.getByRole('button', { name: 'Turn on alerts' }).focus();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Turn on alerts' })); });
        expect(screen.queryByRole('status')).toBeNull();
        expect(document.activeElement).toBe(main);
    });

    it('a member who moved on while Turn on alerts ran keeps their place when the strip goes', async () => {
        await mount();
        let finish: () => void = () => undefined;
        h.auth.subscribeToPush.mockImplementation(() => new Promise<void>((resolve) => {
            finish = () => { h.auth.isPushActive = true; resolve(); };
        }));
        h.auth.checkPushSubscription.mockResolvedValue(true);
        const elsewhere = document.createElement('button');
        document.body.appendChild(elsewhere);
        const turnOn = screen.getByRole('button', { name: 'Turn on alerts' });
        turnOn.focus();
        await act(async () => { fireEvent.click(turnOn); });
        elsewhere.focus();
        await act(async () => { finish(); });
        expect(screen.queryByRole('status')).toBeNull();
        expect(document.activeElement).toBe(elsewhere);
        elsewhere.remove();
    });
});

describe('the snooze and the flow, as values', () => {
    const store = () => {
        const m = new Map<string, string>();
        return {
            getItem: (k: string) => m.get(k) ?? null,
            setItem: (k: string, v: string) => { m.set(k, v); },
            removeItem: (k: string) => { m.delete(k); },
            m,
        };
    };

    it('a snooze written at t holds until t + 14 days, and no store holds nothing', () => {
        const s = store();
        expect(alertsPromptSnoozed(NOW, s)).toBe(false);
        snoozeAlertsPrompt(NOW, s);
        expect(alertsPromptSnoozed(NOW + ALERTS_SNOOZE_MS - 1, s)).toBe(true);
        expect(alertsPromptSnoozed(NOW + ALERTS_SNOOZE_MS, s)).toBe(false);
        expect(alertsPromptSnoozed(NOW, null)).toBe(false);
    });

    it('an old dismissal that cannot be moved (a full quota: writes refused, removes allowed) holds on this visit and the next', () => {
        const s = store();
        s.m.set(LEGACY_ALERTS_DISMISS_KEY, 'true');
        const quotaFull = { ...s, setItem: () => { throw new DOMException('quota', 'QuotaExceededError'); } };
        expect(alertsPromptSnoozed(NOW, quotaFull)).toBe(true);
        expect(alertsPromptSnoozed(NOW + 60_000, quotaFull)).toBe(true);
        expect(s.m.get(LEGACY_ALERTS_DISMISS_KEY)).toBe('true');
        // Once the store takes the write, the old key moves onto a snooze from that read and is gone.
        expect(alertsPromptSnoozed(NOW + 120_000, s)).toBe(true);
        expect(s.m.has(LEGACY_ALERTS_DISMISS_KEY)).toBe(false);
        expect(s.m.get(ALERTS_SNOOZE_KEY)).toBe(String(NOW + 120_000 + ALERTS_SNOOZE_MS));
    });

    it('turnOnThisDevice: null when the subscription holds, failed when it does not, blocked when the browser now refuses', async () => {
        expect(await turnOnThisDevice(async () => undefined, async () => true)).toBeNull();
        expect(await turnOnThisDevice(async () => undefined, async () => false)).toBe('failed');
        expect(await turnOnThisDevice(async () => { throw new Error('x'); }, async () => true)).toBe('failed');
        g.Notification = { permission: 'denied' };
        expect(await turnOnThisDevice(async () => { throw new Error('x'); }, async () => true)).toBe('blocked');
    });
});
