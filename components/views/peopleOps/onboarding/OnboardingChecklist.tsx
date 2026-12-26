import React from 'react';

/**
 * The org's onboarding checklist and one track's ticks, as 1k draws it: a compact list (a row is its line, not a button's
 * height), each item a checkbox for whoever may tick it (hr:manager, or the track's own sponsor; nobody on their own
 * track) and a plain line for everyone else. A tick target is 44px on a phone only. Shared by the Onboarding page's focal
 * card and the member's record (the member and their sponsor).
 */
export interface OnboardingChecklistProps {
    items: readonly { id: string; label: string }[];
    ticked: ReadonlySet<string>;
    mayTick: boolean;
    /** The item being ticked or unticked right now, if any. */
    busyItemId: string | null;
    onTick: (itemId: string, ticked: boolean) => void;
}

export default function OnboardingChecklist({ items, ticked, mayTick, busyItemId, onTick }: OnboardingChecklistProps) {
    return (
        <ul className="flex flex-col gap-0.5" data-testid="onboarding-checklist">
            {items.map((item) => {
                const on = ticked.has(item.id);
                const glyph = <i className={`fa-solid ${on ? 'fa-circle-check text-ok' : 'fa-circle text-faint'} text-[11px]`} aria-hidden="true" />;
                const words = <span className={on ? 'font-medium text-ink' : 'text-ink-2'}>{item.label}</span>;
                return (
                    <li key={item.id}>
                        {mayTick ? (
                            <button
                                type="button"
                                role="checkbox"
                                aria-checked={on}
                                disabled={busyItemId === item.id}
                                onClick={() => onTick(item.id, !on)}
                                className="flex w-full items-center gap-2 rounded-md px-1 py-0.5 max-md:min-h-11 text-left text-[12.5px] leading-[1.35] hover:bg-ghost outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line"
                            >
                                {glyph}{words}
                            </button>
                        ) : (
                            <span className="flex items-center gap-2 px-1 py-0.5 text-[12.5px] leading-[1.35]">{glyph}{words}<span className="sr-only">{on ? ', done' : ', not done'}</span></span>
                        )}
                    </li>
                );
            })}
        </ul>
    );
}
