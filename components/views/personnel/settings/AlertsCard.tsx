import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSession } from '../../../../contexts/SessionContext';
import { formatUserDate } from '../../../../lib/time';
import { usePushNotification } from '../../../../contexts/PushNotificationContext';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { ActionButton, MonoLabel } from '../../../shared/ui';
import { canReceiveEam } from '../../../../lib/eam';
import { roleGrantsOf } from '../../../../lib/officeGrants';
import { isClientTier } from '../../../../lib/clientTier';
import SettingsCard from './SettingsCard';
import { ALERT_PROBLEM_WORDS, deviceLabel, serverSentence, type AlertProblem } from './settingsModel';
import { thisDevicePushEndpoint, unsubscribeThisDevicePush } from '../../../../lib/pushDevice';
import { permissionBlocked, pushSupported, turnOffThisDevice, turnOnThisDevice } from '../../../../lib/alertsPrompt';

/** One of the member's own push devices, as `user:list_push_devices` answers it (lib/db/users.ts OwnPushDevice). */
export interface PushDeviceRow { id: string; label: string | null; addedAt: string; current: boolean }
/** `asked`: the read named this browser's endpoint, so a list without it says that nothing is sent here. */
type DeviceList = { state: 'loading' } | { state: 'failed' } | { state: 'ready'; devices: PushDeviceRow[]; asked: boolean };

/**
 * "Alerts" — push on THIS device (pass [#1l] "How the org reaches me"). The state is the browser's own
 * subscription, said as On / Off for this device (it is not presence). Turning it on runs the register flow
 * `user:subscribe_push` sits behind; once on, the member can send themselves a test (`user:test_push`), set the
 * device up again, or turn alerts off here alone. A failure says which step stopped it. Below it, the member's
 * other devices (`user:list_push_devices`, their own only), each with Remove (`user:remove_push_device`). A list
 * that could not be read says so, never an empty one.
 */
export default function AlertsCard() {
    const { currentUser } = useSession();
    const { isPushActive, subscribeToPush, checkPushSubscription } = usePushNotification();
    const { rpcAction, orgMeta } = useData();
    const { addToast } = useNotification();
    const [devices, setDevices] = useState<DeviceList>({ state: 'loading' });
    const [removing, setRemoving] = useState<string | null>(null);
    const [registering, setRegistering] = useState(false);
    const [testing, setTesting] = useState(false);
    const [turningOff, setTurningOff] = useState(false);
    const [problem, setProblem] = useState<AlertProblem | null>(null);
    const device = useMemo(() => deviceLabel(typeof navigator !== 'undefined' ? navigator.userAgent : null), []);
    // Turning alerts on swaps Turn on (focused) for Send a test, and turning them off swaps back; focus
    // follows to the new control instead of falling to the page.
    const testRef = useRef<HTMLElement>(null);
    const focusTestRef = useRef(false);
    const turnOnRef = useRef<HTMLElement>(null);
    const focusTurnOnRef = useRef(false);
    // On is the browser's subscription AND the server's row: a row that has gone (a manager signed them out everywhere, or it
    // was removed from another device) means nothing is sent here, whatever the browser still holds. A list not read says
    // nothing, so the browser's word stands.
    const thisRow = devices.state === 'ready' ? devices.devices.find((d) => d.current) ?? null : null;
    const on = isPushActive && !(devices.state === 'ready' && devices.asked && thisRow === null);
    useEffect(() => {
        if (on && focusTestRef.current) {
            focusTestRef.current = false;
            testRef.current?.focus();
        } else if (!on && focusTurnOnRef.current) {
            focusTurnOnRef.current = false;
            turnOnRef.current?.focus();
        }
    }, [on]);

    const signedIn = !!currentUser;
    const loadDevices = useCallback(async () => {
        try {
            const currentEndpoint = await thisDevicePushEndpoint();
            const answer = await rpcAction('user:list_push_devices', currentEndpoint ? { currentEndpoint } : {}) as { devices?: unknown } | null;
            if (!Array.isArray(answer?.devices)) throw new Error('unreadable');
            setDevices({ state: 'ready', devices: answer.devices as PushDeviceRow[], asked: currentEndpoint !== null });
        } catch {
            setDevices({ state: 'failed' });
        }
    }, [rpcAction]);
    useEffect(() => {
        if (!signedIn) return;
        void (async () => { await loadDevices(); })();
    }, [signedIn, loadDevices]);

    if (!currentUser) return null;

    const formatDate = (iso: string) => formatUserDate(iso, { timezone: currentUser.timezone, dateFormat: currentUser.dateFormat });
    const others = devices.state === 'ready' ? devices.devices.filter((d) => !d.current) : [];

    const removeDevice = async (d: PushDeviceRow) => {
        if (removing) return;
        setRemoving(d.id);
        try {
            await rpcAction('user:remove_push_device', { deviceId: d.id });
            setDevices((cur) => (cur.state === 'ready' ? { ...cur, devices: cur.devices.filter((x) => x.id !== d.id) } : cur));
            addToast('Device removed', null, '', { variant: 'success' });
        } catch (e) {
            addToast('Device not removed', null, '', { variant: 'error', description: serverSentence(e, 'Try again.') });
            void loadDevices();
        } finally {
            setRemoving(null);
        }
    };

    const register = async () => {
        if (registering) return;
        setProblem(null);
        if (!pushSupported()) { setProblem('unsupported'); return; }
        if (permissionBlocked()) { setProblem('blocked'); return; }
        setRegistering(true);
        focusTestRef.current = !on;
        try {
            // The same flow as the shell's alerts prompt (lib/alertsPrompt.ts).
            const failure = await turnOnThisDevice(subscribeToPush, checkPushSubscription);
            if (failure) setProblem(failure);
            else addToast('Alerts are on for this device', null, '', { variant: 'success' });
            void loadDevices();
        } finally {
            setRegistering(false);
        }
    };

    /**
     * Off on this device alone: the browser unsubscribes first (that is what stops the alerts), then its row goes from the
     * member's list. A row that could not be named or removed is pruned at the next push's 410, so it never fails the act.
     */
    const turnOff = async () => {
        if (turningOff) return;
        setProblem(null);
        setTurningOff(true);
        const row = thisRow;
        focusTurnOnRef.current = true;
        const off = await turnOffThisDevice(async () => {
            await unsubscribeThisDevicePush();
            if (row) await rpcAction('user:remove_push_device', { deviceId: row.id }).catch(() => undefined);
        }, checkPushSubscription);
        if (off) {
            addToast('Alerts are off for this device', null, '', { variant: 'success' });
        } else {
            focusTurnOnRef.current = false;
            addToast('Alerts not turned off', null, '', { variant: 'error', description: 'Try again.' });
        }
        setTurningOff(false);
        void loadDevices();
    };

    const sendTest = async () => {
        if (testing) return;
        setTesting(true);
        try {
            await rpcAction('user:test_push', {});
            addToast('Test sent', null, '', { variant: 'success' });
        } catch (e) {
            addToast('Test not sent', null, '', { variant: 'error', description: serverSentence(e, 'Try again.') });
        } finally {
            setTesting(false);
        }
    };

    // Who gets emergency messages: the receive grant or any staff read permission (lib/eam.ts
    // canReceiveEam, the server's own set), and never a Client — by the system Client role id, whatever
    // the role holds. On the ROLE's grants, as the server's recipient set is (an office never adds a
    // recipient).
    const emergency = !isClientTier(currentUser, orgMeta) && canReceiveEam(roleGrantsOf(currentUser));

    return (
        <SettingsCard title="Alerts" data-testid="settings-alerts">
            <div className="flex flex-col divide-y divide-line-2">
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 pb-4 last:pb-0">
                    <div className="min-w-0">
                        <p className="text-[13px] text-ink">This device</p>
                        {(device || thisRow) && (
                            <p className="text-[12px] text-mute">
                                {[device, thisRow ? `Added ${formatDate(thisRow.addedAt)}` : null].filter(Boolean).join(' · ')}
                            </p>
                        )}
                    </div>
                    <div className="flex items-center gap-3">
                        <MonoLabel size="sm" tone={on ? 'ok' : 'faint'} weight="semibold" data-testid="alerts-device-state">
                            {on ? 'On' : 'Off'}
                        </MonoLabel>
                        {on ? (
                            <>
                                <ActionButton variant="ghost" size="sm" onClick={() => { void sendTest(); }} loading={testing} ref={testRef}>
                                    Send a test
                                </ActionButton>
                                <ActionButton variant="link" onClick={() => { void register(); }} disabled={registering || turningOff}>
                                    Set up again
                                </ActionButton>
                                <ActionButton variant="link" onClick={() => { void turnOff(); }} loading={turningOff} disabled={registering}>
                                    Turn off
                                </ActionButton>
                            </>
                        ) : (
                            <ActionButton variant="primary" size="sm" onClick={() => { void register(); }} loading={registering} ref={turnOnRef}>
                                Turn on
                            </ActionButton>
                        )}
                    </div>
                    {problem && (
                        <p role="alert" className="basis-full flex items-start gap-1.5 text-[12px] text-risk">
                            <i className="fa-solid fa-circle-exclamation mt-[2px] text-[11px]" aria-hidden="true" />
                            <span>{ALERT_PROBLEM_WORDS[problem]}</span>
                        </p>
                    )}
                </div>

                {others.map((d) => (
                    <div key={d.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 py-4 last:pb-0" data-testid="alerts-other-device">
                        <div className="min-w-0">
                            <p className="text-[13px] text-ink">{d.label ?? 'Another device'}</p>
                            <p className="text-[12px] text-mute">{`Added ${formatDate(d.addedAt)}`}</p>
                        </div>
                        <div className="flex items-center gap-3">
                            <MonoLabel size="sm" tone="ok" weight="semibold">On</MonoLabel>
                            <ActionButton variant="ghost" size="sm" onClick={() => { void removeDevice(d); }} loading={removing === d.id}
                                aria-label={`Remove ${d.label ?? 'this device'}`}>
                                Remove
                            </ActionButton>
                        </div>
                    </div>
                ))}

                {devices.state === 'failed' && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 py-4 last:pb-0" data-testid="alerts-devices-unread">
                        <p role="alert" className="flex items-start gap-1.5 text-[12px] text-risk">
                            <i className="fa-solid fa-circle-exclamation mt-[2px] text-[11px]" aria-hidden="true" />
                            <span>Your other devices could not be loaded.</span>
                        </p>
                        <ActionButton variant="link" onClick={() => { void loadDevices(); }}>Try again</ActionButton>
                    </div>
                )}

                {emergency && (
                    <div className="pt-4" data-testid="alerts-emergency">
                        <p className="text-[13px] text-ink">Emergency messages</p>
                        <p className="text-[12px] text-mute">You receive these because of a permission you hold.</p>
                        <p className="text-[12px] text-mute">They ring at full volume and can’t be muted.</p>
                    </div>
                )}
            </div>
        </SettingsCard>
    );
}
