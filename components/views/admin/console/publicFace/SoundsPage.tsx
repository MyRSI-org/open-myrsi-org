import React, { useMemo, useState } from 'react';
import { useConfig } from '../../../../../contexts/ConfigContext';
import { isEamToneChoice } from '../../../../../lib/eamTone';
import { refusalText } from '../../../../../lib/voiceDock';
import { Field, MonoLabel, Panel, Segmented, TextInput } from '../../../../shared/ui';
import ConsolePage from '../shell/ConsolePage';
import type { ConsolePageRenderProps } from '../registry/types';
import { SaveRow } from './SectionParts';
import { EAM_TONE_OPTIONS, PAGE_EXPLAINER, SOUND_FIELDS, brandingPayload, soundProblems, soundsOf, soundsSet } from './identityModel';
import { useSectionDraft } from './useSectionDraft';

/**
 * Branding › Sounds. All six sounds: the emergency message's first (none, the built-in tone or the org's own file, played once), then the five the app plays. Its
 * one Save is `admin:update_branding_config` (admin:config:branding) with ONLY this page's changed fields: the server merges them, so the name, the logo and the
 * duty settings are untouched. The duty mode stays in Modules.
 */
export default function SoundsPage({ page }: ConsolePageRenderProps) {
    const { brandingConfig, updateBrandingConfig } = useConfig();
    const d = useSectionDraft(useMemo(() => soundsOf(brandingConfig), [brandingConfig]), 'public.sounds');
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);
    const problems = soundProblems(d.draft, d.changed);

    const save = async () => {
        setSaving(true);
        setFailed(null);
        setSaved(false);
        try {
            await updateBrandingConfig(brandingPayload(d.draft, d.changed));
            d.settle();
            setSaved(true);
        } catch (e) {
            setFailed(refusalText(e, 'Nothing changed. Try again in a moment.'));
        } finally {
            setSaving(false);
        }
    };

    const eamTone = d.draft.eamTone;
    const eamNote = eamTone === 'none'
        ? 'No sound. The message still takes over the screen.'
        : eamTone === 'builtin'
            ? 'A short two-tone alarm, played once.'
            : 'Played once. If it can’t play, the built-in tone plays instead.';
    const count = soundsSet(d.draft);

    return (
        <ConsolePage page={page} explainer={PAGE_EXPLAINER['public.sounds']} meta={<span data-testid="sounds-count">{`${count} of ${SOUND_FIELDS.length + 1} set`}</span>}>
            <div className="flex flex-col gap-6" data-testid="page-sounds">
                {/* The loud one, apart: what plays when an emergency message takes over a member's screen. */}
                <Panel padding="md" className="flex flex-col gap-3 border-risk/30" data-testid="eam-tone-choice">
                    <div className="flex items-center gap-2.5">
                        <i className="fa-solid fa-tower-broadcast text-[13px] text-risk" aria-hidden="true" />
                        <MonoLabel as="h2" size="xs" tone="accent" weight="bold" className="tracking-[0.14em]">Emergency message</MonoLabel>
                    </div>
                    <Field label="Sound" control={false} hint={<span data-testid="eam-sound-note">{eamNote}</span>}>
                        <Segmented
                            label="Emergency message sound"
                            options={EAM_TONE_OPTIONS}
                            value={eamTone}
                            onChange={(v) => { if (isEamToneChoice(v)) { d.set('eamTone', v); setSaved(false); } }}
                            size="sm"
                            className="self-start max-w-full flex-wrap"
                        />
                    </Field>
                    {eamTone === 'file' && (
                        <Field label="Emergency message file" error={problems.eamSoundUrl}>
                            <TextInput
                                type="url"
                                inputMode="url"
                                autoComplete="off"
                                spellCheck={false}
                                placeholder="https://…/sound.mp3"
                                value={d.draft.eamSoundUrl}
                                onChange={(e) => { d.set('eamSoundUrl', e.target.value); setSaved(false); }}
                                className="font-mono text-[12px]"
                            />
                        </Field>
                    )}
                </Panel>

                <section aria-label="The app’s sounds" className="flex flex-col gap-4">
                    <p className="text-[12.5px] leading-[1.5] text-mute">Each is an https link to an .mp3 file. An empty one plays nothing.</p>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        {SOUND_FIELDS.map((f) => (
                            <Field key={f.key} label={f.label} error={problems[f.key]}>
                                <TextInput
                                    type="url"
                                    inputMode="url"
                                    autoComplete="off"
                                    spellCheck={false}
                                    placeholder="https://…/sound.mp3"
                                    value={d.draft[f.key]}
                                    onChange={(e) => { d.set(f.key, e.target.value); setSaved(false); }}
                                    className="font-mono text-[12px]"
                                />
                            </Field>
                        ))}
                    </div>
                </section>

                <SaveRow
                    count={d.changed.size}
                    saving={saving}
                    saved={saved}
                    blocked={Object.keys(problems).length > 0}
                    label="Save sounds"
                    onSave={() => { void save(); }}
                    onDiscard={() => { d.discard(); setFailed(null); }}
                    failedTitle="The sounds did not save."
                    failed={failed}
                />
            </div>
        </ConsolePage>
    );
}
