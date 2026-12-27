import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import StockRow from '../components/views/search/rows/StockRow';
import { landSearchAnswer } from '../components/views/search/useSearchAnswer';
import { searchDepotEntry, type SearchHit } from '../lib/search/kinds';

// =============================================================================
// The stock row on the page and the landing of a two-mirror group. The row sets each depot's figure in bold and a depot
// below its floor in the risk tone, with the store's name; a stock group that answered `failed` with the other store's rows
// lands those rows (a one-mirror kind's failed group still lands none).
// =============================================================================

const hit = (over: Partial<SearchHit> = {}): SearchHit => ({
    id: 'kit-81', kind: 'stock', title: 'Medigel, 214 units across 3 depots', sub: 'Area18 180 · Everus 28 · Port Tressler 6, below its floor', at: null,
    link: '?view=quartermaster&item=81', rung: 2, why: 'Name starts with', mine: false, status: 'quartermaster', marks: ['below'],
    places: [searchDepotEntry({ place: 'Area18', figure: '180', below: false }), searchDepotEntry({ place: 'Everus', figure: '28', below: false }), searchDepotEntry({ place: 'Port Tressler', figure: '6', below: true })],
    ...over,
});

describe('the stock row', () => {
    it('draws the total, each depot with its figure, the one below its floor in the risk tone, and the store', () => {
        render(<StockRow hit={hit()} selected={false} onOpen={() => undefined} />);
        expect(screen.getByText('Medigel, 214 units across 3 depots')).toBeTruthy();
        expect(screen.getByText('180').tagName).toBe('B');
        expect(screen.getByText('6, below its floor').className).toContain('text-risk');
        expect(screen.getByText('180').className).not.toContain('text-risk');
        expect(screen.getByText('Quartermaster')).toBeTruthy();
    });

    it('a Warehouse item names its store; with no depots it reads its words', () => {
        render(<StockRow hit={hit({ id: 'wh-51', status: 'warehouse', places: undefined, sub: 'Area18 1,200' })} selected={false} onOpen={null} />);
        expect(screen.getByText('Warehouse')).toBeTruthy();
        expect(screen.getByText('Area18 1,200')).toBeTruthy();
    });
});

describe('a two-mirror group lands the rows of the store that answered', () => {
    it('a failed stock group keeps its rows; a failed one-mirror group keeps none; an off group none', () => {
        const got = landSearchAnswer({
            groups: [
                { kind: 'stock', state: 'failed', hits: [hit()], truncated: false, cap: 20 },
                { kind: 'request', state: 'failed', hits: [{ ...hit(), id: 'SR-AAA001', kind: 'request', link: '?view=request-detail&request=SR-AAA001' }], truncated: false, cap: 20 },
                { kind: 'hull', state: 'off', hits: [{ ...hit(), kind: 'hull', id: '1' }], truncated: true, cap: 20 },
            ],
        }, ['stock', 'request', 'hull']);
        expect(got?.map((g) => [g.kind, g.state, g.hits.map((x) => x.id), g.truncated])).toEqual([
            ['stock', 'failed', ['kit-81'], false], ['request', 'failed', [], false], ['hull', 'off', [], false],
        ]);
    });
});
