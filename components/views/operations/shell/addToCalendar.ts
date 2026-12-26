/**
 * Add to calendar, in the browser. A Blob and a download: no request, no feed, no read path. The file is lib/opCalendarFile.ts;
 * this is the part that needs a window.
 */
import { OperationStatus, type HydratedOperation } from '../../../../types';
import { isWithheld, startMsOf } from '../../../../lib/operations/lanes';
import { operationLink } from '../../../../lib/operations/phase';
import { opCalendarFile, opCalendarFileName } from '../../../../lib/opCalendarFile';

type CalendarOp = Pick<HydratedOperation, 'id' | 'name' | 'status' | 'scheduledStart' | 'scheduledEnd' | 'activeStartTime'> & { withheld?: unknown };

/** Offered only where there is an event to add: never on a withheld stub, never with no start, never once it has closed. */
export const mayAddToCalendar = (op: CalendarOp): boolean =>
    !isWithheld(op) && op.status !== OperationStatus.Concluded && startMsOf(op) !== null;

/** The deep link back to the operation, on this org's own address. */
const deepLinkOf = (operationId: string): string => new URL(operationLink(operationId, null), `${window.location.origin}/`).href;

/**
 * Hand a built file to the browser as a download. False when there was nothing to make. v16 Events EB: the event page's Add
 * to calendar saves through this too (components/views/events/EventPage.tsx).
 */
export function saveCalendarFile(file: string | null, fileName: string): boolean {
    if (file === null) return false;
    const url = URL.createObjectURL(new Blob([file], { type: 'text/calendar;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    return true;
}

/** Build the file and hand it to the browser. False when there was nothing to make. */
export function saveOperationCalendarFile(op: CalendarOp, nowMs: number = Date.now()): boolean {
    return saveCalendarFile(opCalendarFile(op, deepLinkOf(op.id), nowMs), opCalendarFileName(op.name));
}
