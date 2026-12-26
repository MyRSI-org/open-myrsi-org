import React, { useId } from 'react';
import { ActionButton, MonoLabel, Panel } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { stepEyebrow, type SetupStepProps } from './setupTypes';
import { DONE_COPY, DONE_ROWS, doneLede } from './setupWizardCopy';
import type { ConsolePageId } from '../../../../lib/adminConsole/pages';

// =============================================================================
// DoneStep — first-time setup, step 6 of 6. No canvas draws it, so it is written in the setup
// steps' register: the eyebrow, a title that states a fact, a lede that says what the org IS now,
// then WHERE EACH THING LIVES NOW — one row per thing the wizard touched (identity, alerts,
// modules) plus the public page, the switch setup deliberately did not flip. The primary is the
// only way forward; there is no BACK from DONE — everything is in Admin.
//
// The rows' links go through the console's gate (UI follows auth: hidden, never disabled — a viewer
// who cannot open a row's page sees its place as words). Each row opens its own console page (every
// page has an address). Nothing here writes.
// =============================================================================

export interface DoneStepProps extends SetupStepProps {
    /** `setupState.fresh` — the org had no members at claim. */
    fresh: boolean;
    /** `publicPageConfig.enabled === true`. */
    pageOn: boolean;
    /**
     * May the viewer open this console page (lib/navManifest.ts canOpenConsolePage), holding the row's own `permission`
     * where it names one? False renders the place as words.
     */
    canOpen: (page: ConsolePageId, permission?: string) => boolean;
    /** Leave the wizard for that console page. */
    onOpen: (page: ConsolePageId) => void;
}

export default function DoneStep({ onContinue, stepIndex, stepCount, fresh, pageOn, canOpen, onOpen }: DoneStepProps) {
    const headingId = useId();
    return (
        <Panel
            clip={false}
            as="section"
            padding="lg"
            aria-labelledby={headingId}
            data-testid="done-step"
            data-fresh={fresh ? '' : undefined}
            data-page-on={pageOn ? 'true' : 'false'}
        >
            <div>
                <div className="flex items-center gap-3">
                    <span
                        aria-hidden="true"
                        className="inline-flex size-[34px] flex-none items-center justify-center rounded-full border border-ok/30 bg-ok/10 text-ok"
                    >
                        <i className="fa-solid fa-check text-[13px]" />
                    </span>
                    <MonoLabel as="div" size="xs" tone="accent" className="tracking-[0.2em]" data-testid="done-step-eyebrow">
                        {stepEyebrow(stepIndex, stepCount)}
                    </MonoLabel>
                </div>
                {/* <h1>: one heading register per shell — the wizard shell draws no heading of its own, and the
                       pre-session cards (VerifyBits.CardTitle) title with h1 too. The WHERE eyebrow below is
                       the h2 under it, so the outline stays contiguous. */}
                <h1 id={headingId} className="mt-[13px] font-sans text-[23px] font-bold leading-[1.2] tracking-[-0.015em] text-ink text-pretty">
                    {DONE_COPY.title}
                </h1>
                <p className="mt-[10px] text-[14px] leading-[1.65] text-mute text-pretty" data-testid="done-step-lede">
                    {doneLede({ fresh, pageOn })}
                </p>
                <p className="mt-[8px] text-[13px] leading-[1.6] text-mute text-pretty" data-testid="done-step-arrivals">
                    {DONE_COPY.arrivals}
                </p>

                <MonoLabel as="h2" size="xs" tone="faint" className="mt-[22px] tracking-[0.2em]">
                    {DONE_COPY.whereEyebrow}
                </MonoLabel>
                <ul role="list" aria-label={DONE_COPY.whereLabel} className="mt-[10px] flex flex-col gap-[9px]">
                    {DONE_ROWS.map(row => (
                        <li
                            key={row.key}
                            data-testid={`done-row-${row.key}`}
                            className="flex items-center gap-[14px] rounded-[11px] border border-line bg-panel-2 px-[15px] py-[13px]"
                        >
                            <i aria-hidden="true" className={cx('fa-solid w-4 flex-none text-center text-[13px] text-dim', row.icon)} />
                            <div className="flex min-w-0 flex-1 flex-col gap-[5px]">
                                <span className="text-[13px] font-semibold leading-none text-ink">{row.name}</span>
                                {/* 12px, the law's prose floor — this line is a sentence. */}
                                <span className="text-[12px] leading-[1.5] text-mute text-pretty">{row.note}</span>
                            </div>
                            {canOpen(row.page, row.permission) ? (
                                <ActionButton
                                    variant="link"
                                    onClick={() => onOpen(row.page)}
                                    className="flex-none max-w-[55%] whitespace-normal text-right"
                                    data-testid="done-row-link"
                                    trailing={<i className="fa-solid fa-arrow-right text-[10px]" />}
                                >
                                    {row.where}
                                </ActionButton>
                            ) : (
                                <MonoLabel size="xs" tone="dim" className="flex-none" data-testid="done-row-where">
                                    {row.where}
                                </MonoLabel>
                            )}
                        </li>
                    ))}
                </ul>

                <div className="mt-[18px] flex items-start gap-[10px] border-t border-line-2 pt-4">
                    <i aria-hidden="true" className={cx('fa-solid mt-[3px] text-[11px] text-faint', pageOn ? 'fa-eye' : 'fa-eye-slash')} />
                    <MonoLabel as="p" size="xs" tone="dim" className="leading-[1.7]" data-testid="done-step-foot">
                        {pageOn ? DONE_COPY.footPageOn : DONE_COPY.footPageOff}
                    </MonoLabel>
                </div>

                <div className="sticky bottom-0 z-10 mt-[26px] flex items-center gap-3 border-t border-line-2 bg-panel pt-3 pb-[max(0.75rem,var(--bar-inset-bottom))]">
                    <ActionButton
                        variant="primary"
                        className="flex-1"
                        onClick={onContinue}
                        data-testid="done-step-primary"
                        trailing={<i className="fa-solid fa-arrow-right text-[12px]" />}
                    >
                        {DONE_COPY.primary}
                    </ActionButton>
                </div>
            </div>
        </Panel>
    );
}
