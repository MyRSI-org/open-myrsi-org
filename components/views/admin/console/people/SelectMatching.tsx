import React from 'react';
import { ActionButton } from '../../../../shared/ui';
import { grouped } from '../shell/consoleNav';

interface SelectMatchingProps {
    /** The rows a box can tick on the page shown. */
    pageIds: readonly number[];
    /** Every row a box can tick that the filters leave, on every page (the viewer's own excluded). */
    matchIds: readonly number[];
    isSelected: (id: number) => boolean;
    onSelectAll: () => void;
    onClear: () => void;
}

/**
 * The bulk bar's reach past the page: once every row on the page is ticked and the filters leave more, "All N on this
 * page are selected. Select all M matching"; once all M are, "All M matching are selected." with Clear selection. Nothing
 * while the filters leave no more than the page.
 */
export default function SelectMatching({ pageIds, matchIds, isSelected, onSelectAll, onClear }: SelectMatchingProps) {
    if (matchIds.length <= pageIds.length) return null;
    const allMatching = matchIds.every(isSelected);
    const allPage = pageIds.length > 0 && pageIds.every(isSelected);
    if (!allMatching && !allPage) return null;
    return (
        <p className="basis-full flex flex-wrap items-center gap-x-2 text-[12.5px] text-ink-2" data-testid="select-matching">
            {allMatching ? (
                <>
                    <span>{`All ${grouped(matchIds.length)} matching are selected.`}</span>
                    <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={onClear}>Clear selection</ActionButton>
                </>
            ) : (
                <>
                    <span>{`All ${grouped(pageIds.length)} on this page are selected.`}</span>
                    <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={onSelectAll}>{`Select all ${grouped(matchIds.length)} matching`}</ActionButton>
                </>
            )}
        </p>
    );
}
