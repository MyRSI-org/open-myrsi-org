import React from 'react';
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import HullRow from '../components/views/search/rows/HullRow';
import type { SearchHit } from '../lib/search/kinds';

// A ship row's tag. An org hull reads HULL · ORG; one model's hulls lent to the org read HULL · LOANED.
const hit = (status: string): SearchHit => ({ id: status === 'org' ? '1001' : 'model-1', kind: 'hull', title: 'Reclaimer', sub: '', at: null, link: '?view=fleet&hull=1001', rung: 2, why: 'Name starts with', mine: false, status });

describe('the ship row tags its kind as the canvas does', () => {
    it.each([['org', 'Hull · Org'], ['members', 'Hull · Loaned']])('%s reads %s (drawn upper case)', (status, word) => {
        const { container } = render(<HullRow hit={hit(status)} selected={false} onOpen={null} />);
        const tag = Array.from(container.querySelectorAll('span')).find((s) => s.textContent === word);
        expect(tag).toBeTruthy();
        expect(tag?.className).toContain('uppercase');
    });
});
