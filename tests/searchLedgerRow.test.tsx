import React from 'react';
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { SEARCH_ROWS } from '../components/views/search/rows';
import type { SearchHit } from '../lib/search/kinds';

// =============================================================================
// The ledger row draws what a line was found by. Its reference leads in the mono face (a line found by it shows it), its
// state stays in its colour, and a line titled by its reference draws the reference once.
// =============================================================================

const ID = '00000000-0000-4000-8000-000000000902';
const line = (over: Partial<SearchHit> = {}): SearchHit => ({
    id: ID, kind: 'ledger', title: 'Fuel run', sub: 'Deposit', at: null, link: `?view=finances&page=ledger&entry=${ID}`,
    rung: 1, why: 'Exact match', mine: false, status: 'Confirmed', mono: 'KESTREL-02', ...over,
});
const draw = (hit: SearchHit) => {
    const Row = SEARCH_ROWS.ledger;
    return render(<Row hit={hit} selected={false} onOpen={() => {}} />).container;
};

describe('the ledger row', () => {
    it('a line found by its reference draws the reference before its title, in the mono face, beside its state', () => {
        const el = draw(line());
        const ref = [...el.querySelectorAll('.font-mono')].find((n) => n.textContent === 'KESTREL-02');
        expect(ref).toBeTruthy();
        expect(el.textContent).toContain('KESTREL-02 Fuel run');
        expect(el.textContent).toContain('Confirmed');
    });

    it('a line titled by its reference draws it once', () => {
        const el = draw(line({ title: 'KESTREL-02' }));
        expect(el.textContent?.split('KESTREL-02').length).toBe(2);
    });

    it('a line with no reference draws its title alone', () => {
        const el = draw(line({ mono: undefined }));
        expect(el.textContent).toContain('Fuel run');
        expect(el.querySelector('.font-mono.font-medium')).toBeNull();
    });
});
