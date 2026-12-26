import React from 'react';
import MonoLabel from '../../../shared/ui/surface/MonoLabel';

/**
 * The classification banner across the top of a bulletin's or an advisory's card (x6, the Bulletins board): the record's
 * marking, the canonical string, centred between two hairlines. Quiet tokens: a marking is not a risk, so it wears no
 * state hue. The marking is never cut: a long one (a level and its caveats, which come last) wraps onto a second line and
 * the hairlines give way, down to nothing, at phone width.
 */
export default function ClassificationBand({ marking, testId }: { marking: string; testId?: string }) {
    return (
        <div className="flex items-center gap-3 border-b border-line-2 bg-well px-4 py-1 md:px-5" data-testid={testId}>
            <span aria-hidden="true" className="h-px min-w-0 flex-1 bg-line-2" />
            <MonoLabel size="md" tone="ink" weight="semibold" tracking="wide" className="min-w-0 break-words text-center" data-marking="">{marking}</MonoLabel>
            <span aria-hidden="true" className="h-px min-w-0 flex-1 bg-line-2" />
        </div>
    );
}
