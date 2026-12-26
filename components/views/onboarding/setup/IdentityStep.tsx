import React, { useCallback, useState } from 'react';
import { useConfig } from '../../../../contexts/ConfigContext';
import { useSession } from '../../../../contexts/SessionContext';
import { ActionButton, Banner, Field, ImageField, MonoLabel, Panel, TextInput } from '../../../shared/ui';

import AccentPicker from '../../admin/appearance/AccentPicker';
import SurfacePicker from '../../admin/appearance/SurfacePicker';
import DoorDraftPreview from '../../admin/appearance/DoorDraftPreview';
import {
    draftFromServer,
    IDENTITY_COPY,
    identityPatchOf,
    MAX_MOTTO,
    MAX_NAME,
    mergeServerIdentity,
    themePayload,
    validateIdentity,
    WRITE_FAILED,
    WRITE_FAILED_BODY,
    WRITE_FIELDS,
    type IdentityDraft,
    type IdentityField,
    type IdentityWrite,
} from '../../admin/appearance/identityForm';
import { stepEyebrow, type SetupStepProps } from './setupTypes';
import SectionHead from '../../../shared/ui/surface/SectionHead';

/**
 * First-time setup, step 3 — the org's identity. "This is where every other screen gets its
 * colour."
 *
 * Two columns from 48rem of the STEP's own container (never a viewport variant — the door
 * inside lays out by its own container): the card on the left — name, motto, accent, surface,
 * icon, banner, BACK + SAVE AND CONTINUE — and on the right the LIVE PREVIEW, the actual front
 * door wearing the draft, with the PUBLIC PAGE IS OFF note under it.
 *
 * ONE card, ONE save (Baseline §E): SAVE AND CONTINUE writes in order — the identity
 * (`admin:update_branding_identity`, ONLY the touched name, icon, motto and banner; the page's
 * switch untouched), then the theme (accent + surface, enabled) — then calls `onContinue`. A
 * failure stops at the failing write and the risk banner names WHICH of the two did not save and
 * where its fields live (Branding › Identity); what landed before it is kept. BACK never writes. A `settings_update` mid-edit (the step's own first
 * write refreshes `main`) never overwrites a typed field: the dirty set survives the merge.
 *
 * The accent and the surface are the `admin:config:theme` half of the step; a viewer without
 * it sees neither control and the theme write is skipped (hide, don't disable).
 */

const THEME_PERMISSION = 'admin:config:theme';

type Phase = 'idle' | 'saving';

export default function IdentityStep({ onBack, onContinue, stepIndex, stepCount }: SetupStepProps) {
    const { brandingConfig, publicPageConfig, themeConfig, updateBrandingIdentity, updateThemeConfig } = useConfig();
    const { hasPermission } = useSession();
    const canTheme = hasPermission(THEME_PERMISSION);

    const server = { brandingConfig, publicPageConfig, themeConfig };
    const [draft, setDraft] = useState<IdentityDraft>(() => draftFromServer(server));
    const [dirty, setDirty] = useState<ReadonlySet<IdentityField>>(() => new Set<IdentityField>());
    const [phase, setPhase] = useState<Phase>('idle');
    const [problem, setProblem] = useState<string | null>(null);
    const [failed, setFailed] = useState<{ write: IdentityWrite; message: string | null } | null>(null);

    // A server blob landing under the form (this step's own first write refreshes `main`; another
    // admin's save) takes every field the admin has NOT touched — the touched ones survive.
    const [prevServer, setPrevServer] = useState(server);
    if (brandingConfig !== prevServer.brandingConfig || publicPageConfig !== prevServer.publicPageConfig || themeConfig !== prevServer.themeConfig) {
        setPrevServer(server);
        setDraft((prev) => mergeServerIdentity(prev, draftFromServer(server), dirty));
    }

    const edit = useCallback(<K extends IdentityField>(field: K, value: IdentityDraft[K]) => {
        setDraft((prev) => ({ ...prev, [field]: value }));
        setDirty((prev) => (prev.has(field) ? prev : new Set<IdentityField>(prev).add(field)));
        setProblem(null);
    }, []);

    const clearDirty = (write: IdentityWrite) => {
        setDirty((prev) => {
            const next = new Set<IdentityField>(prev);
            for (const field of WRITE_FIELDS[write]) next.delete(field);
            return next;
        });
    };

    const save = async () => {
        const wrong = validateIdentity(draft);
        if (wrong) {
            setProblem(wrong);
            return;
        }
        setProblem(null);
        setFailed(null);
        setPhase('saving');
        // The two writes, in order: the identity's touched fields, then the theme. Stop at the first
        // failure and say which one — what saved before it is kept.
        const patch = identityPatchOf(draft, dirty);
        const writes: Array<{ write: IdentityWrite; run: () => Promise<void> }> = [];
        if (patch) writes.push({ write: 'identity', run: () => updateBrandingIdentity(patch) });
        if (canTheme) writes.push({ write: 'theme', run: () => updateThemeConfig(themePayload(draft)) });
        for (const { write, run } of writes) {
            try {
                await run();
                clearDirty(write);
            } catch (err) {
                setFailed({ write, message: err instanceof Error && err.message ? err.message : null });
                setPhase('idle');
                return;
            }
        }
        setPhase('idle');
        onContinue();
    };

    const saving = phase === 'saving';
    const pageOn = publicPageConfig.enabled === true;
    const theme = { accent: draft.accent, surface: draft.surface };

    return (
        <div className="@container w-full" data-testid="identity-step">
            <div className="grid grid-cols-1 items-start gap-[22px] @min-[48rem]:grid-cols-2">
                <Panel clip={false} as="section" padding="lg" aria-labelledby="identity-step-title">
                    {/* The rail's own eyebrow (VerifyBits): STEP n OF m in the org's accent, as every other card on
                        the rail paints it; the card title is the page's h1 — the shell has none (one heading register). */}
                    <SectionHead as="div" title={stepEyebrow(stepIndex, stepCount)} />
                    <h1 id="identity-step-title" className="mt-3 text-[21px] font-bold leading-[1.25] tracking-[-0.015em] text-ink">{IDENTITY_COPY.title}</h1>
                    <p className="mt-[9px] text-[13.5px] leading-[1.6] text-mute text-pretty">{IDENTITY_COPY.lede}</p>

                    <div className="mt-[22px] flex flex-col gap-[18px]">
                        <Field label={IDENTITY_COPY.name} required>
                            <TextInput
                                type="text"
                                inputMode="text"
                                autoComplete="organization"
                                maxLength={MAX_NAME}
                                value={draft.name}
                                onChange={(e) => edit('name', e.target.value)}
                                className="font-semibold"
                            />
                        </Field>

                        <Field label={`${IDENTITY_COPY.motto} · ${IDENTITY_COPY.mottoOptional}`} hint={`${draft.motto.length} / ${MAX_MOTTO}`}>
                            <TextInput
                                type="text"
                                inputMode="text"
                                autoComplete="off"
                                maxLength={MAX_MOTTO}
                                value={draft.motto}
                                onChange={(e) => edit('motto', e.target.value)}
                            />
                        </Field>

                        {canTheme && (
                            <>
                                <Field label={IDENTITY_COPY.accent} control={false} hint={IDENTITY_COPY.accentHint}>
                                    <AccentPicker label={IDENTITY_COPY.accent} value={draft.accent} onChange={(hex) => edit('accent', hex)} />
                                </Field>

                                <Field label={IDENTITY_COPY.surface} control={false}>
                                    <SurfacePicker label={IDENTITY_COPY.surface} value={draft.surface} accent={draft.accent} onChange={(ground) => edit('surface', ground)} />
                                </Field>
                            </>
                        )}

                        <ImageField
                            label={IDENTITY_COPY.icon}
                            feature="branding"
                            preview="square"
                            dropLabel={IDENTITY_COPY.iconDrop}
                            value={draft.iconUrl}
                            onChange={(next) => edit('iconUrl', next ?? '')}
                        />

                        <ImageField
                            label={IDENTITY_COPY.banner}
                            feature="public-page"
                            preview="landscape"
                            dropLabel={IDENTITY_COPY.bannerDrop}
                            value={draft.heroImageUrl}
                            onChange={(next) => edit('heroImageUrl', next ?? '')}
                        />
                    </div>

<div className="sticky bottom-0 z-10 mt-[26px] flex flex-col gap-3 border-t border-line-2 bg-panel pt-3 pb-[max(0.75rem,var(--bar-inset-bottom))]">
                    {problem && (
                        <Banner tone="warn" title={problem} className="mt-[18px]" />
                    )}
                    {failed && (
                        <Banner tone="risk" title={WRITE_FAILED[failed.write]} className="mt-[18px]" data-testid="identity-save-failed" data-write={failed.write}>
                            {failed.message ? `${failed.message} ` : ''}{WRITE_FAILED_BODY[failed.write]}
                        </Banner>
                    )}

                    <div className="flex items-center gap-3">
                        {onBack && (
                            <ActionButton variant="ghost" onClick={onBack} disabled={saving} className="uppercase tracking-[0.1em]">{IDENTITY_COPY.back}</ActionButton>
                        )}
                        <ActionButton
                            variant="primary"
                            className="flex-1 uppercase tracking-[0.1em]"
                            onClick={save}
                            loading={saving}
                            trailing={<i className="fa-solid fa-arrow-right text-[11px]" aria-hidden="true" />}
                        >
                            {saving ? IDENTITY_COPY.saving : IDENTITY_COPY.save}
                        </ActionButton>
                    </div>
</div>
                </Panel>

                <div className="flex min-w-0 flex-col gap-3">
                    <DoorDraftPreview
                        draft={{ name: draft.name, iconUrl: draft.iconUrl, motto: draft.motto, heroImageUrl: draft.heroImageUrl }}
                        theme={theme}
                        pageOn={pageOn}
                    />
                    <Panel padding="sm" data-testid="identity-page-state" data-page-on={pageOn ? 'true' : 'false'}>
                        <div className="flex items-center gap-[9px]">
                            <i className={`fa-solid ${pageOn ? 'fa-eye' : 'fa-eye-slash'} text-[11px] text-dim`} aria-hidden="true" />
                            <MonoLabel as="h3" size="xs" tone="ink" weight="bold" className="tracking-[0.18em]">{pageOn ? IDENTITY_COPY.pageOnWord : IDENTITY_COPY.pageOffWord}</MonoLabel>
                        </div>
                        <p className="mt-[10px] text-[12px] leading-[1.6] text-mute text-pretty">{pageOn ? IDENTITY_COPY.pageOn : IDENTITY_COPY.pageOff}</p>
                    </Panel>
                </div>
            </div>
        </div>
    );
}
