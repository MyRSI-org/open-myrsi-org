import React, { useCallback, useEffect, useState } from 'react';
import { useConfig } from '../../../../../contexts/ConfigContext';
import { useNavActions } from '../../../../../contexts/useNavActions';
import { ActionButton, Banner, MonoLabel, Panel } from '../../../../shared/ui';
import { rememberCommsSection } from '../../../tools/commsNetsModel';
import { capturePttKey, orgDefaultPttKey, pttKeyLabel } from '../../../../../lib/voiceDock';
import { DEFAULT_PTT_KEY } from '../../../../../lib/commsVoice';
import ConnectionKeys from '../../../../open/ConnectionKeys';
import ConsolePage from '../shell/ConsolePage';
import type { ConsolePageRenderProps } from '../registry/types';

/**
 * Connections › Radio. The net list, its order and the net people start on live in OPERATE › Comms › Nets. What
 * stays here: whether the org's voice server is set up, and the org's DEFAULT push-to-talk key — each member picks
 * their own key in the radio, per browser; this is only the key for those who never do.
 *
 * Opens on comms:manage (radio:manage is its alias), the same permission as the write (`admin:update_radio_config
 * { pttKey }`). The keys are a card of their own (ConnectionKeys), for the Admin role alone.
 */
export default function RadioPage({ page }: ConsolePageRenderProps) {
    const { radioConfig, updateRadioConfig } = useConfig();
    const { setActiveView } = useNavActions();
    const [capturing, setCapturing] = useState(false);
    const [saving, setSaving] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const orgKey = orgDefaultPttKey(radioConfig.pttKey);

    const openNets = () => {
        rememberCommsSection('nets');
        setActiveView('radio-control');
    };

    const save = useCallback((pttKey: string | null) => {
        setSaving(true);
        setRefusal(null);
        updateRadioConfig({ pttKey })
            .catch((e: unknown) => setRefusal(e instanceof Error && e.message ? e.message.replace(/\s*\(ref: [^)]*\)\s*$/, '') : 'The key was not saved. Try again.'))
            .finally(() => setSaving(false));
    }, [updateRadioConfig]);

    useEffect(() => {
        if (!capturing) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.code === 'Tab') return;
            e.preventDefault();
            e.stopPropagation();
            const got = capturePttKey(e.code);
            if ('cancel' in got) {
                setCapturing(false);
                return;
            }
            if (!got.ok) {
                setRefusal(got.reason);
                return;
            }
            setCapturing(false);
            save(got.key);
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [capturing, save]);

    return (
        <ConsolePage page={page} width="narrow" explainer="The voice server and the default push-to-talk key. Nets are set up in Comms › Nets.">
            <div className="flex flex-col gap-5" data-testid="radio-page">
                {radioConfig.configured ? (
                    <Banner tone="ok" variant="boxed" title="LiveKit is set up." data-testid="radio-livekit-ready">
                        Members can talk on the LiveKit nets.
                    </Banner>
                ) : (
                    <Banner tone="warn" variant="boxed" title="LiveKit isn't set up." data-testid="radio-livekit-missing">
                        Nobody can join a LiveKit net until someone with the Admin role adds the keys.
                    </Banner>
                )}

                <Panel
                    padding="md"
                    header={<MonoLabel as="h2" size="md" tone="accent">Nets</MonoLabel>}
                    data-testid="radio-nets-moved"
                >
                    <p className="text-[13px] leading-[1.55] text-ink-2">
                        The nets, their order and the net people start on are set up in Comms › Nets.
                    </p>
                    <ActionButton variant="link" size="sm" className="mt-3 max-md:min-h-11" trailing="→" onClick={openNets}>
                        Open Comms › Nets
                    </ActionButton>
                </Panel>

                <Panel padding="md" header={<MonoLabel as="h2" size="md" tone="accent">Push-to-talk</MonoLabel>} data-testid="radio-ptt">
                    <p className="text-[13px] leading-[1.55] text-ink-2" data-testid="radio-ptt-default">
                        Default push-to-talk key: <span className="font-mono text-ink">{pttKeyLabel(orgKey)}</span>
                    </p>
                    <p className="mt-1.5 text-[12.5px] leading-[1.55] text-mute">
                        Used by members who have not picked their own key.
                    </p>
                    <div className="mt-3 flex flex-wrap items-center gap-2.5">
                        {capturing ? (
                            <>
                                <span className="inline-flex items-center gap-2 rounded-lg border border-accent bg-accent-soft px-3 py-[7px] text-[12px] font-semibold text-ink" role="status">
                                    <span aria-hidden="true" className="size-1.5 rounded-full bg-accent animate-pulse-live" />
                                    Press the key you want
                                </span>
                                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => setCapturing(false)}>Cancel</ActionButton>
                            </>
                        ) : (
                            <>
                                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={saving} disabled={saving} onClick={() => { setRefusal(null); setCapturing(true); }}>
                                    Change
                                </ActionButton>
                                {orgKey !== DEFAULT_PTT_KEY && (
                                    <ActionButton variant="link" size="sm" className="max-md:min-h-11" disabled={saving} onClick={() => save(null)}>
                                        Back to {pttKeyLabel(DEFAULT_PTT_KEY)}
                                    </ActionButton>
                                )}
                            </>
                        )}
                    </div>
                    {refusal && <p className="mt-2 text-[12.5px] text-warn-soft" role="alert">{refusal}</p>}
                </Panel>

                <ConnectionKeys services={['livekit', 'starcomms']} />
            </div>
        </ConsolePage>
    );
}
