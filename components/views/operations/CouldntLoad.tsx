import React from 'react';
import ReadFailed from '../../shared/ui/surface/ReadFailed';
import { announceDetailChanged } from './debrief/debriefClient';

/**
 * A list the operation's detail read could not load (its debrief entries, its deputies) is said in one line with Try
 * again (the kit's ReadFailed), never drawn as an empty list, a count of none or a missing section. Try again asks the
 * shell to read the detail again (the event the realtime relay raises for operation_update), so the next answer
 * replaces this line.
 */
export default function CouldntLoad({ what, operationId, onRetry, className, ...rest }: {
    /** The thing, as a sentence's object: "the deputies", "the actions". */
    what: string;
    className?: string;
} & (
    | { operationId: string; onRetry?: undefined }
    /** v16 Events EB: a list that is not an operation's says so the same way and reads itself again on Try again. */
    | { onRetry: () => void; operationId?: undefined }
) & Omit<React.HTMLAttributes<HTMLDivElement>, 'children'>) {
    return <ReadFailed what={what} onRetry={() => (onRetry ? onRetry() : announceDetailChanged(operationId as string))} className={className} {...rest} />;
}
