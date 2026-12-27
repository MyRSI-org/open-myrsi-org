import React, { useId, useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { useConfig } from '../../../../contexts/ConfigContext';
import { ActionButton, Banner, MonoLabel, Panel, Switch } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { moduleOn, type ModuleSpec } from '../../../../lib/modules';
import { stepEyebrow, type SetupStepProps } from './setupTypes';
import {
    FEATURES_STEP_COPY, FUNDAMENTAL_ROWS, RECOMMENDED_ROWS, featuresPatch, laterFoot, type FeaturesBlob,
} from './featuresStepCopy';

// =============================================================================
// FeaturesStep — first-time setup, step 5 of 6: which modules the org runs. One card, one save:
// the switches are a DRAFT and FINISH SETUP commits — first the modules that differ from the
// org's effective state (`admin:update_features`, only diffs, `{ key: { enabled } }`), then
// `admin:complete_setup`, then `onContinue`. BACK writes nothing. Skipping (no toggles) writes
// no features and still completes — the fundamentals stay on.
//
// The switch reads the EFFECTIVE value (`moduleOn`; a default-ON key at `features = {}` is ON)
// so a fresh org shows the claim seed's fleet/intel OFF and an existing org never sees a module
// it has go dark. A row the person has not touched follows the server if a `features_update`
// lands mid-edit; a touched row keeps the person's choice. Nothing here is a plan, a badge or a
// lock.
// =============================================================================

const messageOf = (e: unknown): string => (e instanceof Error && e.message ? e.message : 'The server did not respond.');

interface ModuleRowProps {
    spec: ModuleSpec;
    on: boolean;
    disabled: boolean;
    onChange: (next: boolean) => void;
}

/**
 * One module row: the icon in ok when on / faint when off, the name, what the org does with
 * it, and the kit Switch at the right. The switch's own label is visually hidden — the row
 * already says the name — but it still NAMES the control (`aria-labelledby`).
 */
const ModuleRow: React.FC<ModuleRowProps> = ({ spec, on, disabled, onChange }) => (
    <li
        data-testid={`features-row-${spec.key}`}
        data-on={on ? '' : undefined}
        className={cx(
            'flex items-center gap-[14px] rounded-[11px] border px-[15px] py-[13px] transition-[border-color,background-color] duration-150',
            on ? 'border-ok/25 bg-ok/5' : 'border-line bg-panel-2',
        )}
    >
        <i aria-hidden="true" className={cx('fa-solid text-[13px] w-4 flex-none text-center', spec.icon, on ? 'text-ok' : 'text-faint')} />
        <div className="flex-1 min-w-0 flex flex-col gap-[6px]">
            <span className="text-[13px] font-semibold leading-none text-ink">{spec.name}</span>
            {/* 12px, not the canvas's 11.5: the law's prose floor — this line is a sentence. */}
            <span className="text-[12px] leading-[1.5] text-mute text-pretty">{spec.does}</span>
        </div>
        <Switch
            label={spec.name}
            checked={on}
            onChange={onChange}
            disabled={disabled}
            className="flex-none [&>span:last-child]:sr-only"
        />
    </li>
);

interface ModuleGroupProps {
    eyebrow: string;
    rows: readonly ModuleSpec[];
    isOn: (key: string) => boolean;
    disabled: boolean;
    onChange: (key: string, next: boolean) => void;
    className?: string;
}

const ModuleGroup: React.FC<ModuleGroupProps> = ({ eyebrow, rows, isOn, disabled, onChange, className }) => {
    const id = useId();
    return (
        <section aria-labelledby={id} className={cx('flex flex-col gap-[9px]', className)}>
            {/* h2 under the card's h1 title — the outline stays contiguous. */}
            <MonoLabel as="h2" id={id} size="xs" tone="faint" className="tracking-[0.16em]">{eyebrow}</MonoLabel>
            <ul role="list" className="flex flex-col gap-[9px]">
                {rows.map(spec => (
                    <ModuleRow key={spec.key} spec={spec} on={isOn(spec.key)} disabled={disabled} onChange={next => onChange(spec.key, next)} />
                ))}
            </ul>
        </section>
    );
};

type FinishFailure = { write: 'modules' | 'complete'; message: string };

export default function FeaturesStep({ onBack, onContinue, stepIndex, stepCount }: SetupStepProps) {
    const { orgMeta, rpcAction, refreshMainState } = useData();
    const { updateOrgFeatures } = useConfig();
    const headingId = useId();

    const features = orgMeta?.features as FeaturesBlob;
    // The draft is an OVERLAY of the rows the person touched over the org's effective state —
    // so an untouched row follows the server, and init needs no effect.
    const [draft, setDraft] = useState<Readonly<Record<string, boolean>>>({});
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState<FinishFailure | null>(null);

    const isOn = (key: string): boolean => draft[key] ?? moduleOn(features, key);
    const setOn = (key: string, next: boolean) => setDraft(prev => ({ ...prev, [key]: next }));

    const finish = async () => {
        if (busy) return;
        setBusy(true);
        setFailure(null);
        const patch = featuresPatch(features, draft);
        try {
            // Only the diffs; a skipped step writes nothing here.
            if (Object.keys(patch).length > 0) await updateOrgFeatures(patch);
        } catch (e) {
            setFailure({ write: 'modules', message: messageOf(e) });
            setBusy(false);
            return;
        }
        try {
            await rpcAction('admin:complete_setup', {});
        } catch (e) {
            setFailure({ write: 'complete', message: messageOf(e) });
            setBusy(false);
            return;
        }
        // Refresh after CRUD: `setupState` rides the main bundle. A failed refresh never undoes a
        // landed write — the realtime settings_update refetches it anyway.
        try { await refreshMainState(); } catch { /* the write landed; the refetch is best-effort */ }
        setBusy(false);
        onContinue();
    };

    const foot = laterFoot();

    return (
        <Panel clip={false} as="section" padding="lg" aria-labelledby={headingId} data-testid="features-step">
            <div>
                <MonoLabel as="div" size="xs" tone="accent" className="tracking-[0.2em]" data-testid="features-step-eyebrow">
                    {stepEyebrow(stepIndex, stepCount)}
                </MonoLabel>
                {/* <h1>: one heading register per shell — the wizard shell draws no heading of its own, and the
                       pre-session cards (VerifyBits.CardTitle) title with h1 too. */}
                <h1 id={headingId} className="mt-[13px] font-sans text-[23px] font-bold leading-[1.2] tracking-[-0.015em] text-ink">
                    {FEATURES_STEP_COPY.title}
                </h1>
                <p className="mt-[10px] text-[14px] leading-[1.65] text-mute text-pretty">{FEATURES_STEP_COPY.lede}</p>

                <div className="mt-[22px] flex flex-col gap-[9px]">
                    <ModuleGroup eyebrow={FEATURES_STEP_COPY.fundamentals} rows={FUNDAMENTAL_ROWS} isOn={isOn} disabled={busy} onChange={setOn} />
                    <ModuleGroup eyebrow={FEATURES_STEP_COPY.recommended} rows={RECOMMENDED_ROWS} isOn={isOn} disabled={busy} onChange={setOn} className="mt-[10px]" />
                </div>

                <div className="mt-[18px] flex items-start gap-[10px] border-t border-line-2 pt-4">
                    <i aria-hidden="true" className="fa-solid fa-circle-info text-[11px] text-faint mt-[3px]" />
                    <p className="text-[12px] leading-[1.6] text-dim text-pretty" data-testid="features-step-foot">
                        There are <strong className="font-semibold text-mute">{foot.count} more</strong> · {foot.names.join(', ')} and others · {FEATURES_STEP_COPY.footTail}
                    </p>
                </div>

<div className="sticky bottom-0 z-10 mt-[26px] flex flex-col gap-3 border-t border-line-2 bg-panel pt-3 pb-[max(0.75rem,var(--bar-inset-bottom))]">
                {failure && (
                    <Banner
                        tone="risk"
                        className="mt-[18px]"
                        data-testid="features-step-failure"
                        title={failure.write === 'modules' ? FEATURES_STEP_COPY.modulesFailed : FEATURES_STEP_COPY.completeFailed}
                    >
                        {failure.message} {FEATURES_STEP_COPY.retry}
                    </Banner>
                )}

                <div className="flex items-center gap-3">
                    {onBack && (
                        <ActionButton variant="ghost" onClick={onBack} disabled={busy} className="uppercase tracking-[0.1em]">
                            {FEATURES_STEP_COPY.back}
                        </ActionButton>
                    )}
                    <ActionButton
                        variant="primary"
                        className="flex-1 uppercase tracking-[0.1em]"
                        loading={busy}
                        onClick={() => { void finish(); }}
                        trailing={<i className="fa-solid fa-flag-checkered text-[12px]" />}
                    >
                        {FEATURES_STEP_COPY.finish}
                    </ActionButton>
                </div>
</div>
            </div>
        </Panel>
    );
}
