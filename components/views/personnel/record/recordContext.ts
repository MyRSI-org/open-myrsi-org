import { createContext, use, useEffect } from 'react';
import type { PersonnelRecord } from '../../../../types';
import type { PersonnelRecordStatus } from '../../../../hooks/usePersonnelRecord';

/**
 * What a part a mount hands the record (the Manage panel, SelfActions in the header, or a later module's) reads from
 * the record it sits in. MemberRecord provides it; the part is a ReactNode its mount passed in, so this is how it
 * reaches the one read without fetching the member a second time.
 */
export interface RecordContextValue {
    status: PersonnelRecordStatus;
    record: PersonnelRecord | null;
    /** Read the record again (after a write the part made). */
    retry: () => void;
    /** The Manage tab is the one on screen. The panel reads nothing of its own before it first is. */
    manageOpen: boolean;
    /**
     * The Manage panel says whether it has anything for this viewer on this record (`null`: not known yet, the record
     * is still loading). The record draws the Manage tab only for `false`.
     */
    reportManageEmpty: (empty: boolean | null) => void;
    /**
     * The Manage panel says whether any of its blocks holds an unsaved edit, so the Manage tab can carry a mark while
     * another tab is on screen (a draft outlives a tab switch, and the mark says one is waiting).
     */
    reportManageDirty: (dirty: boolean) => void;
}

export const RecordContext = createContext<RecordContextValue | null>(null);

export function useRecordContext(): RecordContextValue {
    const ctx = use(RecordContext);
    if (!ctx) throw new Error('useRecordContext must be used inside a MemberRecord');
    return ctx;
}

/** Lets the Manage panel report whether it has anything to draw (see `reportManageEmpty`); `undefined` says nothing. */
export function useReportManageEmpty(empty: boolean | null | undefined): void {
    const { reportManageEmpty } = useRecordContext();
    useEffect(() => { if (empty !== undefined) reportManageEmpty(empty); }, [empty, reportManageEmpty]);
}

/** Lets the Manage panel report an unsaved edit in any block (see `reportManageDirty`); cleared when it unmounts. */
export function useReportManageDirty(dirty: boolean): void {
    const { reportManageDirty } = useRecordContext();
    useEffect(() => { reportManageDirty(dirty); }, [dirty, reportManageDirty]);
    useEffect(() => () => reportManageDirty(false), [reportManageDirty]);
}
