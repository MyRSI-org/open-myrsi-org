import React from 'react';
import SearchRow, { type SearchRowProps } from './SearchRow';
import { searchDepotOf } from '../../../../lib/search/kinds';
import { STORE_ICON } from '../../../../lib/navManifest';

/**
 * A stock item: one row an item, its total across its depots, then each depot with its figure in bold and a depot below
 * its floor in the risk tone ("Area18 180 · Everus 28 · Port Tressler 6, below its floor"); the store's glyph and its
 * name in the quiet ink.
 */
export default function StockRow(props: SearchRowProps) {
    const { hit } = props;
    const store = hit.status === 'warehouse' ? 'warehouse' : 'quartermaster';
    const depots = (hit.places ?? []).map((entry) => ({ entry, d: searchDepotOf(entry) })).filter((x): x is { entry: string; d: NonNullable<ReturnType<typeof searchDepotOf>> } => x.d !== null);
    const line = depots.length === 0 ? undefined : (
        <>
            {depots.map(({ entry, d }, i) => (
                <React.Fragment key={entry}>
                    {i > 0 && ' · '}
                    {d.place}{' '}
                    {d.below
                        ? <b className="font-semibold text-risk">{d.figure}, below its floor</b>
                        : <b className="font-semibold text-ink">{d.figure}</b>}
                </React.Fragment>
            ))}
        </>
    );
    return (
        <SearchRow
            {...props}
            body={{ icon: STORE_ICON[store], iconTone: 'text-info', line, tag: { word: store === 'warehouse' ? 'Warehouse' : 'Quartermaster' } }}
        />
    );
}
