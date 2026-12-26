import React, { useMemo, useState } from 'react';
import { useConfig } from '../../../../../contexts/ConfigContext';
import { useNotification } from '../../../../../contexts/NotificationContext';
import { refusalText } from '../../../../../lib/voiceDock';
import { ActionButton, Field, Panel, Switch, TextInput } from '../../../../shared/ui';
import ConsolePage from '../shell/ConsolePage';
import type { ConsolePageRenderProps } from '../registry/types';
import { ClientsTile } from './BrandTiles';
import { SaveRow, WithPreview } from './SectionParts';
import TermsEditor from './TermsEditor';
import { heroOf, heroPayload, heroProblems } from './identityModel';
import { DEFAULT_TOS_HTML, LEGAL_EXPLAINER, legalOf, legalPayload } from './legalModel';
import { useSavedWall } from './useSavedWall';
import { useSectionDraft } from './useSectionDraft';

/**
 * Branding › Clients. What clients meet: the Terms of Service (the editor, "Start from the template", Publish terms:
 * `admin:update_branding_config` with only the terms, admin:config:branding), the Discord invite they are sent to, and the
 * client shell as they see it (the Clients tile, larger). The terms' draft waits in the draft store across a tab switch, with
 * the tab's Unsaved mark (`public.legal`); a refusal is said in the server's words above its row and the draft stays.
 */
export default function ClientsPage({ page }: ConsolePageRenderProps) {
    const wall = useSavedWall();
    return (
        <ConsolePage page={page} explainer={LEGAL_EXPLAINER}>
            <WithPreview preview={<Panel padding="sm" aria-label="What a client sees" data-testid="clients-preview"><ClientsTile w={wall} size="large" /></Panel>}>
                <div className="flex flex-col gap-8">
                    <TermsSection />
                    <ClientInvite />
                </div>
            </WithPreview>
        </ConsolePage>
    );
}

/** The Terms of Service: one field, one Save (Publish terms). */
function TermsSection() {
    const { brandingConfig, updateBrandingConfig } = useConfig();
    const { confirm } = useNotification();
    const d = useSectionDraft(useMemo(() => legalOf(brandingConfig), [brandingConfig]), 'public.legal');
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);

    const startFromTemplate = async () => {
        const ok = await confirm({
            title: 'Start again from the template?',
            message: 'The Terms of Service text here is replaced with the default template. Clients see nothing new until you publish.',
            confirmText: 'Use the template',
            variant: 'danger',
        });
        if (!ok) return;
        d.set('termsOfService', DEFAULT_TOS_HTML);
        setSaved(false);
    };

    const save = async () => {
        setSaving(true);
        setFailed(null);
        setSaved(false);
        try {
            await updateBrandingConfig(legalPayload(d.draft, d.changed));
            d.settle();
            setSaved(true);
        } catch (e) {
            setFailed(refusalText(e, 'Nothing changed. Try again in a moment.'));
        } finally {
            setSaving(false);
        }
    };

    return (
        <section aria-labelledby="legal-terms" className="flex flex-col gap-4" data-testid="legal-page">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 id="legal-terms" className="flex items-center gap-2.5 text-[15px] font-semibold text-accent">
                    <i className="fa-solid fa-file-contract text-[13px]" aria-hidden="true" />
                    Terms of Service
                </h3>
                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => { void startFromTemplate(); }} icon={<i className="fa-solid fa-rotate-right text-[11px]" aria-hidden="true" />}>
                    Start from the template
                </ActionButton>
            </div>
            <TermsEditor value={d.draft.termsOfService} onChange={(html) => { d.set('termsOfService', html); setSaved(false); }} />
            <SaveRow
                count={d.changed.size}
                saving={saving}
                saved={saved}
                blocked={false}
                label="Publish terms"
                onSave={() => { void save(); }}
                onDiscard={() => { d.discard(); setFailed(null); }}
                failedTitle="The terms were not published."
                failed={failed}
            />
        </section>
    );
}

/**
 * Discord invite for clients (was Connections › Discord's Invite for clients). A client turned away for their reputation
 * gets an "Open Discord" button. It goes to the invite on Identity, unless "Use a different invite" is on: then to the one
 * typed here (`admin:update_hero_config`, the existing write). Switching it off takes the different invite away at once.
 */
function ClientInvite() {
    const { heroCardConfig, updateHeroCardConfig, publicPageConfig } = useConfig();
    const d = useSectionDraft(useMemo(() => heroOf(heroCardConfig), [heroCardConfig]), 'public.legal:invite');
    const stored = heroOf(heroCardConfig).discordUrl.trim() !== '';
    const [opened, setOpened] = useState(false);
    const different = stored || opened || d.draft.discordUrl.trim() !== '';
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);
    const problems = heroProblems(d.draft, d.changed);
    const identityInvite = typeof publicPageConfig?.discordUrl === 'string' ? publicPageConfig.discordUrl.trim() : '';

    const write = async (url: string) => {
        setSaving(true);
        setFailed(null);
        setSaved(false);
        try {
            await updateHeroCardConfig(heroPayload(heroCardConfig, { discordUrl: url }));
            d.settle();
            setSaved(url !== '');
        } catch (e) {
            setFailed(refusalText(e, 'Nothing changed. Try again in a moment.'));
        } finally {
            setSaving(false);
        }
    };
    const flip = (on: boolean) => {
        setOpened(on);
        if (on) return;
        // Off: the different invite goes now, and clients are sent to the one on Identity.
        d.discard();
        if (stored) void write('');
    };

    return (
        <section aria-labelledby="client-invite" className="flex flex-col gap-4" data-testid="client-invite">
            <h3 id="client-invite" className="flex items-center gap-2.5 text-[15px] font-semibold text-accent">
                <i className="fa-brands fa-discord text-[13px]" aria-hidden="true" />
                Discord invite for clients
            </h3>
            <p className="text-[13px] leading-[1.55] text-ink-2" data-testid="client-invite-identity">
                {identityInvite
                    ? <>{'Clients use your Identity invite: '}<span className="font-mono text-[12px] text-ink">{identityInvite}</span></>
                    : 'Clients use your Identity invite. Identity has none yet, so a client turned away is shown no Discord button.'}
            </p>
            <Switch
                label="Use a different invite"
                checked={different}
                onChange={flip}
                disabled={saving}
                hint="A client turned away for their reputation gets an “Open Discord” button, to ask your staff for a review."
                data-testid="client-invite-switch"
            />
            {different && (
                <>
                    <Field label="Different invite" error={problems.discordUrl}>
                        <TextInput
                            type="url"
                            inputMode="url"
                            autoComplete="off"
                            spellCheck={false}
                            value={d.draft.discordUrl}
                            onChange={(e) => { d.set('discordUrl', e.target.value); setSaved(false); }}
                            placeholder="https://discord.gg/…"
                            className="font-mono text-[12px]"
                            data-testid="client-invite-input"
                        />
                    </Field>
                    <SaveRow
                        count={d.changed.size}
                        saving={saving}
                        saved={saved}
                        blocked={Object.keys(problems).length > 0}
                        label="Save invite"
                        onSave={() => { void write(d.draft.discordUrl.trim()); }}
                        onDiscard={() => { d.discard(); setFailed(null); }}
                        failedTitle="The client invite did not save."
                        failed={failed}
                    />
                </>
            )}
            {!different && failed !== null && <p role="alert" className="text-[12px] text-risk" data-testid="client-invite-refused">{failed}</p>}
        </section>
    );
}
