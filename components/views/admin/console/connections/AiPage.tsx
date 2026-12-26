import React, { useState } from 'react';
import { useConfig } from '../../../../../contexts/ConfigContext';
import { refusalText } from '../../../../../lib/voiceDock';
import { ActionButton, Banner, MonoLabel, Panel, Switch } from '../../../../shared/ui';
import ChoiceCard from '../../../../shared/ui/surface/ChoiceCard';
import ConnectionKeys from '../../../../open/ConnectionKeys';
import ConsolePage from '../shell/ConsolePage';
import { useConsoleHome } from '../shell/ConsoleHomeContext';
import type { ConsolePageRenderProps } from '../registry/types';
import { AI_KEY_WORDS, AI_MODELS, chosenModel, type AiKeyFact, type AiModel } from './aiModel';

/**
 * Connections › AI (was the v15 AIConfigTab under LegacyMount). Connections draws AI's health, and the key is a card of its
 * own (ConnectionKeys), so this page is Radio's density; the key's state in words (never the key, never masked; only whether
 * one is saved, from console_home), the AI switch and the model. Each takes effect at once and sends only its own field
 * through `admin:update_ai_config` (admin:config:ai, the permission the page opens on); a refusal is said in the server's
 * words and the control goes back to what is saved.
 */
export default function AiPage({ page }: ConsolePageRenderProps) {
    const { aiConfig, updateAIConfig } = useConfig();
    const { read: home, retry } = useConsoleHome();
    // What the viewer just asked for, drawn until the refresh after the write lands (or the write is refused).
    const [pending, setPending] = useState<{ enabled?: boolean; model?: AiModel }>({});
    const [refusal, setRefusal] = useState<string | null>(null);
    const saving = pending.enabled !== undefined || pending.model !== undefined;

    const facts = home.status === 'ok' ? home.data.areas.connections : undefined;
    const keyFact: AiKeyFact = home.status === 'error' || facts?.state === 'unavailable'
        ? 'unavailable'
        : facts?.state === 'ok' && facts.data.ai !== undefined ? facts.data.ai : 'loading';

    const enabled = pending.enabled ?? aiConfig?.enabled === true;
    const model = pending.model ?? chosenModel(aiConfig?.model);
    const savedUnknown = aiConfig?.model && chosenModel(aiConfig.model) === null ? aiConfig.model : null;

    const write = async (field: { enabled: boolean } | { model: AiModel }) => {
        setRefusal(null);
        setPending(field);
        try {
            await updateAIConfig(field);
        } catch (e) {
            setRefusal(refusalText(e, 'That was not saved. Try again in a moment.'));
        } finally {
            setPending({});
        }
    };

    return (
        <ConsolePage page={page} width="narrow" explainer="Gemini, on the org’s own key: dossier summaries in Intelligence and after-action drafts in debriefs.">
            <div className="flex flex-col gap-5" data-testid="ai-page">
                {keyFact === 'own_key' && (
                    <Banner tone="ok" variant="boxed" title={AI_KEY_WORDS.own_key.title} data-testid="ai-key-saved">{AI_KEY_WORDS.own_key.body}</Banner>
                )}
                {keyFact === 'not_set_up' && (
                    <Banner tone="warn" variant="boxed" title={AI_KEY_WORDS.not_set_up.title} data-testid="ai-key-missing">{AI_KEY_WORDS.not_set_up.body}</Banner>
                )}
                {keyFact === 'unavailable' && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1" data-testid="ai-key-unread">
                        <p role="status" className="text-[12.5px] text-mute">{AI_KEY_WORDS.unavailable}</p>
                        <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => { void retry(); }}>Try again</ActionButton>
                    </div>
                )}

                <Panel padding="md" header={<MonoLabel as="h2" size="md" tone="accent">AI features</MonoLabel>} data-testid="ai-switch-panel">
                    <Switch
                        label="AI features"
                        hint="Dossier summaries in Intelligence and after-action drafts in debriefs."
                        checked={enabled}
                        disabled={saving}
                        onChange={(next) => { void write({ enabled: next }); }}
                        consequence={enabled ? 'On. Turning it off stops new summaries and drafts at once.' : 'Off. Turning it on starts them at once.'}
                        data-testid="ai-enabled"
                    />
                </Panel>

                <Panel padding="md" header={<MonoLabel as="h2" size="md" tone="accent">Model</MonoLabel>} data-testid="ai-model-panel">
                    <ChoiceCard<AiModel>
                        name="ai-model"
                        legend="Which Gemini model"
                        hideLegend
                        columns={1}
                        options={AI_MODELS.map((m) => ({ value: m.value, title: m.title, sentence: m.sentence, consequence: m.consequence ?? undefined }))}
                        value={model}
                        onChange={(m) => { if (!saving && m !== model) void write({ model: m }); }}
                    />
                    {savedUnknown && (
                        <p className="mt-3 text-[12.5px] leading-[1.55] text-mute" data-testid="ai-model-unknown">
                            {'Saved now: '}<span className="font-mono text-ink-2">{savedUnknown}</span>{'. Pick one of these to replace it.'}
                        </p>
                    )}
                </Panel>

                <ConnectionKeys services={['gemini']} onChanged={() => { void retry(); }} />

                {refusal && <p role="alert" className="text-[12.5px] text-risk" data-testid="ai-refusal">{refusal}</p>}
            </div>
        </ConsolePage>
    );
}
