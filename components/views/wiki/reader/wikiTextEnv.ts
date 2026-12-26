import { useMemo } from 'react';
import { useNavActions } from '../../../../contexts/useNavActions';
import { formatAddress } from '../../../../lib/addressable';
import type { WikiReaderEnv } from './wikiReaderEnv';

/**
 * What a link chip in a plain text (an operation's order and its debrief) may do outside the Wiki: open a page of the
 * Wiki (a real link, so a new tab works), a unit, a hull. No Write it and no clearance door here: a red link is its
 * words, a withheld one its explainer.
 */
export function useWikiTextEnv(): WikiReaderEnv {
    const { openWiki, viewUnitDetail, openFleet } = useNavActions();
    return useMemo<WikiReaderEnv>(() => ({
        pageHref: (id) => formatAddress('/', { view: 'wiki', entity: { kind: 'page', id } }),
        ...(openWiki ? { openPage: (id: string) => openWiki('home', { page: id }) } : {}),
        ...(viewUnitDetail ? { openUnit: (id: number) => viewUnitDetail(id) } : {}),
        ...(openFleet ? { openHull: (id: number) => openFleet(null, id) } : {}),
    }), [openWiki, viewUnitDetail, openFleet]);
}
