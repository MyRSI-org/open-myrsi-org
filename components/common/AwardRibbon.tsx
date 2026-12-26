import React from 'react';
import { AWARD_RIBBONS, type AwardRibbon } from '../../lib/awards';
import MonoLabel from '../shared/ui/surface/MonoLabel';
import { cx } from '../shared/ui/surface/cx';
import AwardIcon from './AwardIcon';
import { RIBBON_SKIN } from './awardRibbonSkin';

const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

/** The plate (9h's ribbon preview), with its label under it. */
export function RibbonPreview({ name, ribbon, icon, imageUrl, className }: {
    name: string;
    ribbon: AwardRibbon;
    icon?: string | null;
    imageUrl?: string | null;
    className?: string;
}) {
    const skin = RIBBON_SKIN[ribbon];
    return (
        <div className={cx('flex flex-none flex-col items-center gap-[11px]', className)}>
            <div
                className={cx('flex h-[106px] w-[92px] flex-col items-center justify-center gap-[9px] overflow-hidden rounded-[10px] bg-linear-165 motion-safe:transition-colors duration-200', skin.plate, skin.ink)}
                data-testid="ribbon-plate"
                data-ribbon={ribbon}
            >
                <AwardIcon imageUrl={imageUrl} icon={icon} fallbackIcon="fa-solid fa-shield-halved" className="max-h-[30px] max-w-[60px] text-[26px]" />
                <span className="line-clamp-3 w-full break-words px-2 text-center font-mono text-[8.5px] font-bold uppercase leading-[1.35] tracking-[0.08em]">{name}</span>
            </div>
            <MonoLabel size="xs" tone="faint" className="tracking-[0.1em]">Ribbon preview</MonoLabel>
        </div>
    );
}

/** The five swatches: the one in use framed in ink. */
export function RibbonSwatches({ value, onChange, disabled = false }: { value: AwardRibbon; onChange: (next: AwardRibbon) => void; disabled?: boolean }) {
    return (
        <div role="group" aria-label="Ribbon" className="flex flex-wrap gap-1.5">
            {AWARD_RIBBONS.map((r) => (
                <button
                    key={r}
                    type="button"
                    aria-pressed={value === r}
                    aria-label={RIBBON_SKIN[r].word}
                    disabled={disabled}
                    onClick={() => onChange(r)}
                    data-testid={`ribbon-${r}`}
                    className={cx(
                        'size-[26px] rounded-[7px] border-2 max-sm:size-10 motion-safe:transition-[border-color,transform] duration-150 motion-safe:hover:scale-105',
                        RIBBON_SKIN[r].swatch,
                        value === r ? 'border-ink' : 'border-transparent',
                        FOCUS,
                    )}
                />
            ))}
        </div>
    );
}

/** What a commendation is worth, typed or stepped; the words of a refusal are the caller's (reputationValueOf). */
export function ReputationStepper({ value, onChange, disabled = false, label = 'Member reputation' }: { value: string; onChange: (next: string) => void; disabled?: boolean; label?: string }) {
    const n = Number(value);
    const whole = Number.isInteger(n) && n >= 0;
    const step = (by: number) => onChange(String(Math.max(0, (whole ? n : 0) + by)));
    const stepClass = cx('grid size-6 flex-none place-items-center rounded-md text-dim hover:text-ink hover:bg-ghost max-sm:size-10 motion-safe:transition-colors duration-150', FOCUS);
    return (
        <div className="flex items-center gap-1 rounded-lg border border-line bg-ground px-1.5 py-[5px] focus-within:border-accent-line">
            <button type="button" className={stepClass} disabled={disabled} onClick={() => step(-1)} aria-label={`One less ${label.toLowerCase()}`}>
                <i className="fa-solid fa-minus text-[9px]" aria-hidden="true" />
            </button>
            <span className="flex min-w-0 flex-1 items-baseline justify-center font-mono text-[14px] font-bold text-accent">
                <span aria-hidden="true">+</span>
                <input
                    type="text"
                    inputMode="numeric"
                    value={value}
                    disabled={disabled}
                    onChange={(e) => onChange(e.target.value)}
                    aria-label={label}
                    className="field-sizing-content min-w-[1ch] max-w-[9ch] bg-transparent text-left tabular-nums text-accent outline-hidden"
                    data-testid="reputation-input"
                />
            </span>
            <button type="button" className={stepClass} disabled={disabled} onClick={() => step(1)} aria-label={`One more ${label.toLowerCase()}`}>
                <i className="fa-solid fa-plus text-[9px]" aria-hidden="true" />
            </button>
        </div>
    );
}
