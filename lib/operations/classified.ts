import { OperationStatus } from '../../types.js';

/**
 * The one test of an operation a report's picture draws out: the browser's marks and net (centreModel opCaptureMark, the
 * classified net's titles) and every server read that names an operation outside the operations store (the desk's ready
 * list, the member record, the unit page, a Quartermaster ask, a fleet read, the recents' re-check) all ask it, so a row and
 * its read never disagree.
 *
 * Classified: an operation whose content a member of the same board may be refused (lib/operations/projection.ts
 * operationVerdict): a clearance or a caveat; a PIN operation (off its roster a stub with no name); a draft (hidden to anyone
 * not its staff and not on its roster). A stub itself names nothing, so it is not one.
 */
export interface ClassifiedOpFacts {
    clearanceLevel?: number | null;
    limitingMarkers?: readonly unknown[] | null;
    isSpecial?: boolean | null;
    status?: string | null;
    withheld?: unknown;
}

export const isClassifiedOperation = (op: ClassifiedOpFacts): boolean =>
    (Number(op.clearanceLevel) || 0) > 0 || (op.limitingMarkers?.length ?? 0) > 0
    || (op.isSpecial === true && op.withheld !== 'code') || op.status === OperationStatus.Planning;

/** The marking columns an operations read adds to its select to answer isClassifiedOperation from the row. */
export const OP_MARKING_COLS = 'clearance_level, is_special, op_marks:operation_limiting_markers(marker_id)';

/** A row read with OP_MARKING_COLS (plus its status), as isClassifiedOperation reads it. */
export interface OpMarkingRow {
    status?: unknown;
    clearance_level?: unknown;
    is_special?: unknown;
    op_marks?: ReadonlyArray<{ marker_id?: unknown } | null> | null;
}

/** isClassifiedOperation over a raw row read with OP_MARKING_COLS. */
export const isClassifiedOpRow = (r: OpMarkingRow): boolean => isClassifiedOperation({
    clearanceLevel: typeof r.clearance_level === 'number' ? r.clearance_level : null,
    limitingMarkers: Array.isArray(r.op_marks) ? r.op_marks.filter((m) => m !== null) : null,
    isSpecial: r.is_special === true,
    status: typeof r.status === 'string' ? r.status : null,
});
