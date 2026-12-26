import React, { useState } from 'react';
import { useHR } from '../../../contexts/HRContext';
import { ReadFailed, SkeletonRows } from '../../shared/ui';
import { SKELETON_DELAY_MS } from '../../shared/ui/surface/useShownAfter';

/**
 * An hr list is drawn only once its read has arrived. Before any hr answer it is loading; an answer that came without it (its
 * read failed on the server), or a read that brought no answer, could not tell: never "No applications yet". Try again waits
 * in the first read's skeleton until the read it asked settles, so there is no Try again to press twice meanwhile.
 */
export default function NotYetRead({ what, testId }: { what: 'Your applications' | 'Your interviews' | 'Your transfers' | 'The vacancies'; testId: string }) {
    const { hrRead, refreshHR } = useHR();
    const [asking, setAsking] = useState(false);
    if ((!hrRead.answered && !hrRead.failed) || asking) {
        // The place holds the bars' height (p-6 round three 44px rows) from its first frame, so the card around a quick read
        // never grows from a hairline.
        return (
            <div className="min-h-51 p-6">
                <SkeletonRows rows={3} bar="h-11 rounded-[8px]" label={`Loading ${what.toLowerCase()}`} delay={SKELETON_DELAY_MS} data-testid={testId} />
            </div>
        );
    }
    const again = () => {
        if (asking) return undefined;
        setAsking(true);
        return Promise.resolve(refreshHR()).catch(() => undefined).finally(() => setAsking(false));
    };
    return (
        <ReadFailed
            density="band"
            data-testid={testId}
            words={`${what} couldn't be read`}
            onRetry={again}
            className="justify-center py-5"
        />
    );
}
