import React from 'react';
import { GroupProvenance } from '../../shared/ui/surface/Provenance';
import ActionButton from '../../shared/ui/surface/ActionButton';
import SkeletonRow from '../tools/searchCenter/SkeletonRow';
import type { FormatPrefs } from '../../../lib/time';
import type { SearchedKind, SearchHit } from '../../../lib/search/kinds';
import { countIsFloor, drawsRows, type PageGroup } from './useSearchAnswer';
import { GROUP_WORDS, hitKey } from './searchWords';
import { SEARCH_ROWS } from './rows';

interface SearchGroupProps {
    group: PageGroup;
    selected: string | null;
    canOpen: (hit: SearchHit) => boolean;
    onOpen: (hit: SearchHit) => void;
    onRetry: (kinds: readonly SearchedKind[]) => void;
    prefs?: FormatPrefs;
    /** Standing orders only: whether ended orders are searched too, and its switch. */
    endedOrders?: boolean;
    onEndedOrders?: (on: boolean) => void;
}

/** What Standing orders covered: in force only unless the reader asked for the ended ones too. */
const ORDER_SCOPE_WORDS = {
    inForce: { desk: 'In force only, by default', phone: 'In force only' },
    ended: { desk: 'Ended orders included', phone: 'Ended included' },
} as const;

/**
 * One group of the answer: its provenance line, then its rows on one column. A group not answered yet shimmers over a
 * skeleton row the keys pass over; one that did not answer says so and offers Retry for its own kinds, the rows of any
 * kind of it that did answer staying under the line; one switched off says so and draws nothing under it.
 */
export default function SearchGroup({ group, selected, canOpen, onOpen, onRetry, prefs, endedOrders = false, onEndedOrders }: SearchGroupProps) {
    const words = GROUP_WORDS[group.group];
    const answered = drawsRows(group);
    const orders = group.group === 'orders' && onEndedOrders !== undefined;
    return (
        <section aria-labelledby={`search-group-${group.group}`} data-search-group={group.group}>
            <GroupProvenance
                id={`search-group-${group.group}`}
                label={words.label}
                icon={words.icon}
                iconClassName={words.tone}
                count={answered ? group.hits.length : null}
                truncated={countIsFloor(group)}
                cap={group.cap}
                state={group.state}
                onRetry={group.failedKinds.length > 0 ? () => onRetry(group.failedKinds) : undefined}
                scope={orders ? ORDER_SCOPE_WORDS[endedOrders ? 'ended' : 'inForce'] : undefined}
            />
            {group.state === null && <div aria-hidden="true" data-search-skeleton=""><SkeletonRow /></div>}
            {answered && group.hits.map((hit) => {
                const Row = SEARCH_ROWS[hit.kind as SearchedKind];
                if (!Row) return null;
                const k = hitKey(hit);
                return <Row key={k} hit={hit} selected={selected === k} onOpen={canOpen(hit) ? () => onOpen(hit) : null} prefs={prefs} />;
            })}
            {orders && answered && (
                <div className="flex justify-end border-b border-line px-4 py-1.5 md:px-[18px]">
                    <ActionButton variant="link" size="sm" aria-pressed={endedOrders} onClick={() => onEndedOrders(!endedOrders)}>
                        {endedOrders ? 'In force only' : 'Include ended orders'}
                    </ActionButton>
                </div>
            )}
        </section>
    );
}
