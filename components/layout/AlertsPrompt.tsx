import React, { useEffect, useRef, useState } from 'react';
import Banner from '../shared/ui/surface/Banner';
import ActionButton from '../shared/ui/surface/ActionButton';
import { useAuth } from '../../contexts/AuthContext';
import {
    alertsPromptSnoozed, permissionBlocked, pushSupported, snoozeAlertsPrompt, turnOnThisDevice,
} from '../../lib/alertsPrompt';
import { ALERT_PROBLEM_WORDS } from '../views/personnel/settings/settingsModel';
import { handFocusToMain } from './handFocusToMain';

export const ALERTS_PROMPT_WORDS = 'Alerts are off on this device';

/**
 * The shell's alerts prompt in the top stack. Drawn only once a read of this browser's subscription has answered that there is
 * none: never while that read is unanswered or failed, never while the browser refuses notifications or cannot hold them, and
 * never inside a "Not now" (14 days, lib/alertsPrompt.ts). Settings › Alerts stays the switch; Turn on alerts runs the same flow
 * it does. When a press takes the strip away (Not now, alerts on, the browser now refusing), focus goes to the page's main
 * content, not to the start of the document.
 */
export default function AlertsPrompt({ onTurnedOn }: { onTurnedOn?: () => void }) {
    const { isPushActive, subscribeToPush, checkPushSubscription } = useAuth();
    const [snoozed, setSnoozed] = useState(() => alertsPromptSnoozed(Date.now()));
    /** The subscription read: unanswered, answered none ('off'), or anything else ('untold': on, or the read failed). */
    const [read, setRead] = useState<'pending' | 'off' | 'untold'>('pending');
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState(false);
    const [blocked, setBlocked] = useState(false);
    // Alerts turned off while the shell is open (Settings › Alerts, Turn off): the subscription is read again, and with it the
    // snooze that press left, so a member who has just turned them off is not asked to turn them on.
    const [wasActive, setWasActive] = useState(isPushActive);
    if (wasActive !== isPushActive) {
        setWasActive(isPushActive);
        if (!isPushActive) setRead('pending');
    }
    /** A press in the strip may take it away with the focus on it: hand focus on once it has gone. */
    const pressedRef = useRef(false);

    const askable = !snoozed && !isPushActive && !blocked && pushSupported() && !permissionBlocked();

    // Never "off" before the browser has said so: one read of the subscription first (a member with alerts on never sees it
    // flash), and a read that fails says nothing about this device, so nothing is drawn.
    useEffect(() => {
        if (!askable || read !== 'pending') return;
        let live = true;
        checkPushSubscription().then(
            (active) => {
                if (!live) return;
                if (alertsPromptSnoozed(Date.now())) setSnoozed(true);
                setRead(active ? 'untold' : 'off');
            },
            () => { if (live) setRead('untold'); },
        );
        return () => { live = false; };
    }, [askable, read, checkPushSubscription]);

    const drawn = askable && read === 'off';

    useEffect(() => {
        if (!pressedRef.current) return;
        if (!drawn) {
            pressedRef.current = false;
            handFocusToMain();
        } else if (!busy) {
            pressedRef.current = false;
        }
    });

    if (!drawn) return null;

    const turnOn = async () => {
        if (busy) return;
        pressedRef.current = true;
        setBusy(true);
        setFailed(false);
        const failure = await turnOnThisDevice(subscribeToPush, checkPushSubscription);
        setBusy(false);
        if (failure === 'blocked') setBlocked(true);
        else if (failure) setFailed(true);
        else onTurnedOn?.();
    };

    const notNow = () => {
        pressedRef.current = true;
        snoozeAlertsPrompt(Date.now());
        setSnoozed(true);
    };

    return (
        <Banner
            tone="info"
            data-alerts-prompt=""
            className="rounded-none! px-4! py-2.5! md:px-6!"
            icon={<i className="fa-solid fa-bell" />}
            title={ALERTS_PROMPT_WORDS}
        >
            {failed && <p className="m-0 mb-2 text-ink-2" data-testid="alerts-prompt-failed">{ALERT_PROBLEM_WORDS.failed}</p>}
            <div className="flex flex-wrap items-center gap-2">
                <ActionButton variant="primary" size="sm" loading={busy} onClick={() => { void turnOn(); }}>Turn on alerts</ActionButton>
                <ActionButton variant="ghost" size="sm" onClick={notNow}>Not now</ActionButton>
            </div>
        </Banner>
    );
}
