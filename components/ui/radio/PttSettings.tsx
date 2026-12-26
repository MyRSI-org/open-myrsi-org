import React, { useEffect, useState } from 'react';
import { useRadio } from '../../../contexts/RadioContext';
import { useHIDPTT } from '../../../contexts/HIDPTTContext';
import { ActionButton, MonoLabel, Segmented, Slider } from '../../shared/ui';
import { DOCK_WORDS, capturePttKey, pttKeyLabel, type PttMode } from '../../../lib/voiceDock';

/**
 * Push-to-talk, in the dock where the headset already is: the key is the member's in this browser, captured by
 * pressing it; hold or latch; the org's default named, honestly, as a default; and the hardware binding (WebHID / a
 * controller) that was 20KB of unreachable code — named, with a light that shows the button is heard. Reachable
 * with voice off.
 */
const PttSettings: React.FC = () => {
    const { pttKey, pttMode, browserPttKey, orgPttKey, setPttPrefs, setCapturingKey, volume, setVolume } = useRadio();
    const [capturing, setCapturing] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);

    // While capturing, every key press is the candidate key (the dock's own key listener stands aside).
    useEffect(() => {
        if (!capturing) return;
        setCapturingKey(true);
        const onKey = (e: KeyboardEvent) => {
            if (e.code === 'Tab') return;
            e.preventDefault();
            e.stopPropagation();
            const got = capturePttKey(e.code);
            if ('cancel' in got) {
                setCapturing(false);
                setRefusal(null);
                return;
            }
            if (!got.ok) {
                setRefusal(got.reason);
                return;
            }
            setPttPrefs({ key: got.key, mode: pttMode });
            setRefusal(null);
            setCapturing(false);
        };
        window.addEventListener('keydown', onKey, true);
        return () => {
            window.removeEventListener('keydown', onKey, true);
            setCapturingKey(false);
        };
    }, [capturing, pttMode, setCapturingKey, setPttPrefs]);

    return (
        <section aria-label={DOCK_WORDS.settings} data-testid="ptt-settings" className="flex flex-col gap-3.5">
            <div className="flex flex-col gap-2">
                <MonoLabel size="xs" tone="mute" weight="bold">{DOCK_WORDS.pttKey}</MonoLabel>
                <div className="flex items-center gap-2.5 flex-wrap">
                    {capturing ? (
                        <span data-testid="ptt-capture" className="radio-capture inline-flex items-center gap-2 rounded-lg border border-accent bg-accent-soft px-3 py-[7px] text-[12px] font-semibold text-ink" role="status">
                            <span aria-hidden="true" className="size-1.5 rounded-full bg-accent animate-pulse-live" />
                            {DOCK_WORDS.pressKey}
                        </span>
                    ) : (
                        <kbd data-testid="ptt-key" className="inline-flex items-center rounded-lg border border-line-strong bg-well px-3 py-[7px] font-mono text-[11.5px] font-semibold uppercase tracking-[0.08em] text-ink">
                            {pttKeyLabel(pttKey)}
                        </kbd>
                    )}
                    {capturing ? (
                        <ActionButton variant="ghost" size="sm" onClick={() => { setCapturing(false); setRefusal(null); }}>{DOCK_WORDS.cancel}</ActionButton>
                    ) : (
                        <ActionButton variant="ghost" size="sm" onClick={() => setCapturing(true)}>{DOCK_WORDS.change}</ActionButton>
                    )}
                    {!capturing && browserPttKey !== null && (
                        <ActionButton variant="link" size="sm" onClick={() => setPttPrefs({ key: null, mode: pttMode })}>{DOCK_WORDS.useOrgDefault}</ActionButton>
                    )}
                </div>
                {refusal && <p className="text-[12px] text-warn-soft" role="alert">{refusal}</p>}
            </div>
            <div className="flex flex-col gap-2">
                <MonoLabel size="xs" tone="mute" weight="bold">{DOCK_WORDS.holdOrLatch}</MonoLabel>
                <Segmented
                    size="sm"
                    className="self-start"
                    label={DOCK_WORDS.holdOrLatch}
                    value={pttMode}
                    onChange={(v) => setPttPrefs({ key: browserPttKey, mode: v as PttMode })}
                    options={[{ value: 'hold', label: DOCK_WORDS.hold }, { value: 'latch', label: DOCK_WORDS.latch }]}
                />
                <p className="text-[12px] leading-[1.5] text-mute">{DOCK_WORDS.browserOnly(pttKeyLabel(orgPttKey))}</p>
            </div>
            <Slider label={DOCK_WORDS.volume} min={0} max={100} value={volume} onChange={setVolume} />
            <DevicePtt />
        </section>
    );
};

/** The hardware push-to-talk (WebHID, a controller): named, with a light when its button is down. */
const DevicePtt: React.FC = () => {
    const {
        isSupported, pairedDeviceName, boundButtonLabel, isBinding, bindingPrompt, bindingError, bindGamepad, bindHID,
        cancelBinding, unpair, isPTTActive,
    } = useHIDPTT();
    if (!isSupported) return null;
    return (
        <div className="flex flex-col gap-2" data-testid="device-ptt">
            <MonoLabel size="xs" tone="mute" weight="bold">{DOCK_WORDS.device}</MonoLabel>
            {bindingError && <p className="text-[12px] text-warn-soft" role="alert">{bindingError}</p>}
            {isBinding ? (
                <div className="flex items-center gap-2.5">
                    <span aria-hidden="true" className="size-2 rounded-full bg-warn animate-pulse-live" />
                    <span className="text-[12px] text-ink-2" role="status">{bindingPrompt}</span>
                    <ActionButton variant="ghost" size="sm" className="ml-auto" onClick={cancelBinding}>{DOCK_WORDS.cancel}</ActionButton>
                </div>
            ) : pairedDeviceName ? (
                <div className="flex items-center gap-2.5 rounded-lg border border-line bg-well px-3 py-2">
                    <span
                        aria-hidden="true"
                        data-testid="device-ptt-light"
                        className={`size-2 rounded-full transition-[background-color,box-shadow] duration-150 ${isPTTActive ? 'bg-ok shadow-[0_0_6px_var(--color-ok)]' : 'bg-line-strong'}`}
                    />
                    <div className="flex-1 min-w-0">
                        <p className="text-[12px] text-ink truncate">{pairedDeviceName}</p>
                        {boundButtonLabel && <p className="font-mono text-[10px] text-faint">{boundButtonLabel}</p>}
                    </div>
                    <span className="sr-only">{isPTTActive ? 'Pressed' : 'Not pressed'}</span>
                    <ActionButton variant="link" size="sm" onClick={unpair}>Remove</ActionButton>
                </div>
            ) : null}
            {!isBinding && (
                <div className="flex gap-2">
                    <ActionButton variant="ghost" size="sm" icon={<i className="fa-solid fa-gamepad" aria-hidden="true" />} onClick={bindGamepad}>
                        {pairedDeviceName ? 'Bind a controller again' : 'Controller'}
                    </ActionButton>
                    <ActionButton variant="ghost" size="sm" icon={<i className="fa-brands fa-usb" aria-hidden="true" />} onClick={() => { void bindHID(); }}>
                        {pairedDeviceName ? 'Bind a device again' : 'USB device'}
                    </ActionButton>
                </div>
            )}
        </div>
    );
};

export default PttSettings;
