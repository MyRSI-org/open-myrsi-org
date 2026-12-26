import React, { useCallback, useRef } from 'react';
import type { ServiceTypeConfig } from '../../../types';
import { MonoLabel } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';

/**
 * The service is a card the client presses, never a dropdown: the picker is the first
 * question of the form and the one the whole page hangs off, so it is drawn at card size
 * with the org's own description under each name.
 *
 * The one number under a card is the org's PUBLISHED median pickup — the same number the
 * org's front door and the directory show, computed on the server from the last 90 days and
 * null under five samples. Pickup is when the org takes a request, whichever service it is,
 * so every card wears the one word. With no number there is no line: never a promised ETA,
 * never an average dressed as a guarantee.
 *
 * Semantics are a radio group (the same contract as the kit's Segmented, at card size):
 * `role="radiogroup"` named by `label`, each card a `<button type="button" role="radio"
 * aria-checked>`, roving tabindex, arrows move focus AND selection with wrap, Home / End jump,
 * Space / Enter select. Every pointer path has a keyboard twin.
 */

interface ServicePickerProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'onChange'> {
    /** The org's active services, in the order the org listed them. */
    services: ReadonlyArray<ServiceTypeConfig>;
    /** The chosen service's NAME — the request row stores the name, so the picker trades in it too. */
    value: string | null;
    onChange: (name: string) => void;
    /** The group's accessible name, read before the checked card. */
    label: string;
    /** The published pickup line (`pickupLine(medianPickupMinutes)`); null or absent draws nothing. */
    pickup?: string | null;
    className?: string;
}

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
const CARD_BASE = 'text-left flex flex-col rounded-xl border px-4 py-[17px] min-w-0 transition-[border-color,background-color] duration-150';
const CARD_CHECKED = 'border-accent-line bg-accent-soft';
const CARD_UNCHECKED = 'border-line bg-panel hover:border-line-strong';

export default function ServicePicker({ services, value, onChange, label, pickup = null, className = '', ...rest }: ServicePickerProps) {
    const buttonsRef = useRef<Array<HTMLButtonElement | null>>([]);

    // Select by index, wrapping at the ends, and move focus with the selection so the next
    // arrow press continues from where the choice now is (the native radio contract).
    const selectAt = useCallback((index: number) => {
        const n = services.length;
        if (n === 0) return;
        const i = ((index % n) + n) % n;
        const item = services[i];
        if (!item) return;
        onChange(item.name);
        buttonsRef.current[i]?.focus();
    }, [services, onChange]);

    const onKeyDown = useCallback((e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
        switch (e.key) {
            case 'ArrowRight':
            case 'ArrowDown':
                e.preventDefault();
                selectAt(index + 1);
                break;
            case 'ArrowLeft':
            case 'ArrowUp':
                e.preventDefault();
                selectAt(index - 1);
                break;
            case 'Home':
                e.preventDefault();
                selectAt(0);
                break;
            case 'End':
                e.preventDefault();
                selectAt(services.length - 1);
                break;
            case ' ':
            case 'Enter':
                // One code path for the selection; preventDefault stops the synthetic click
                // that would otherwise call onChange a second time.
                e.preventDefault();
                selectAt(index);
                break;
            default:
                break;
        }
    }, [selectAt, services.length]);

    if (services.length === 0) {
        // An org that has listed nothing yet: the form below cannot be sent, and the client
        // is told why in one line rather than shown an empty grid.
        return (
            <p role="status" className={cx('text-[12.5px] text-mute', className)} data-testid="service-picker-empty">
                This org has not listed a service yet.
            </p>
        );
    }

    // Roving tabindex needs exactly one stop: if `value` matches no card (a retired service)
    // the first card takes it so the group stays reachable by keyboard.
    const hasChecked = services.some((s) => s.name === value);

    return (
        <div
            {...rest}
            role="radiogroup"
            aria-label={label}
            className={cx('grid grid-cols-2 xl:grid-cols-4 gap-3', className)}
        >
            {services.map((s, index) => {
                const checked = s.name === value;
                return (
                    <button
                        key={s.id}
                        ref={(el) => { buttonsRef.current[index] = el; }}
                        type="button"
                        role="radio"
                        aria-checked={checked}
                        tabIndex={checked || (!hasChecked && index === 0) ? 0 : -1}
                        className={cx(CARD_BASE, checked ? CARD_CHECKED : CARD_UNCHECKED, FOCUS)}
                        onClick={() => onChange(s.name)}
                        onKeyDown={(e) => onKeyDown(e, index)}
                    >
                        <span className="flex items-center justify-between" aria-hidden="true">
                            <i className={cx('fa-solid text-[19px]', s.icon, checked ? 'text-accent' : 'text-dim')} />
                            {/* The tick is a second carrier beside the border: colour is never the only one. */}
                            <i className={cx('fa-solid text-[12px]', checked ? 'fa-circle-check text-accent' : 'fa-circle text-trace')} />
                        </span>
                        <span className="mt-[15px] text-[14px] font-semibold leading-[1.25] text-ink">{s.name}</span>
                        {s.description && (
                            // An org may write a long description. An unchecked card clamps it to three
                            // lines so the grid stays a grid; the checked card shows it whole — the client
                            // picked it, they read all of it. The clamp is visual only: the full text is in
                            // the DOM either way, so a screen reader hears every word.
                            <span className="mt-2 text-[12px] leading-[1.5] text-mute text-pretty line-clamp-3">{s.description}</span>
                        )}
                        {pickup && (
                            // The canvas's last line on every card: mono, quiet, one word for the whole org.
                            <MonoLabel size="sm" tone="dim" className="mt-3 block font-normal tracking-[0.1em]" data-testid="pickup-line">{pickup}</MonoLabel>
                        )}
                    </button>
                );
            })}
        </div>
    );
}
