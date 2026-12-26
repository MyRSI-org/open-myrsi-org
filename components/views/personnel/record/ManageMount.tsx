import React, { useState } from 'react';
import { useRecordContext, useReportManageEmpty } from './recordContext';
import { ManagePanelPart } from './recordCode';
import { useManageBlocks } from './useManageBlocks';

/**
 * The `member-record` page's Manage tab: says whether the tab exists from the one verdict the panel draws from
 * (manageVerdict.ts), as soon as the record is read and before the panel's code is here, so the tab is never drawn late and
 * an address naming it (`&tab=manage`) waits on the same answer. The panel's code is asked for when the tab is first opened
 * (or on the tab's intent, `manageTabIntent`), and the panel stays mounted after, so a draft outlives a tab switch.
 */
export default function ManageMount({ onDemoted }: { onDemoted?: (userId: number) => void }) {
    const { record, manageOpen } = useRecordContext();
    const { anyBlock } = useManageBlocks(record);
    // Not known until the record is read: your own record leaves some staff nothing here.
    useReportManageEmpty(record ? !anyBlock : null);
    const [opened, setOpened] = useState(manageOpen);
    if (manageOpen && !opened) setOpened(true);
    if (!opened) return null;
    return <ManagePanelPart onDemoted={onDemoted} reportsEmpty={false} wasOpened />;
}

