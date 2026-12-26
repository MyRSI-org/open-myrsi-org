import React from 'react';
import { useRecordContext, useReportManageEmpty } from '../../components/views/personnel/record/recordContext';

/**
 * A stand-in for ManagePanel in record layout tests: it says it has something (or nothing, `empty`) once the record is
 * read, and draws its marker only while the Manage tab is on screen, as the real panel does.
 */
export function StubManage({ empty = false, testId = 'manage' }: { empty?: boolean; testId?: string }) {
    const { record, manageOpen } = useRecordContext();
    useReportManageEmpty(record ? empty : null);
    return manageOpen && !empty ? <div data-testid={testId}>the staff tools</div> : null;
}
