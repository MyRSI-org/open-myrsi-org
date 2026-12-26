import { describe, it, expect } from 'vitest';
import { didYouMean, editDistance } from '../lib/search/didYouMean';

// =============================================================================
// "Did you mean" runs on what the viewer already holds or not at all. Only a plain word in nothing held is corrected, to
// the nearest held name or name part, within one slip (two from six letters); tokens and phrases stay as typed. The page
// offers it only on the true negative (tests/searchQueryPage.test.tsx).
// =============================================================================

const HELD = ['Mireille Okonkwo', 'okonkwo', 'Pilot Ann', 'ann_rsi', 'Salvage doctrine'];

describe('did you mean, from held names only', () => {
    it('a misspelt colleague: the right name; a slip in a two-word name corrects that word alone', () => {
        expect(didYouMean('okonkow', HELD)).toBe('okonkwo');
        expect(didYouMean('mireile', HELD)).toBe('Mireille');
        expect(didYouMean('salvege doctrine', HELD)).toBe('Salvage doctrine');
    });

    it('nothing held is near (a classified title the browser never held): nothing', () => {
        expect(didYouMean('blackwatr', HELD)).toBeNull();
        expect(didYouMean('blackwatr', [...HELD, 'Blackwater'])).toBe('Blackwater');
        expect(didYouMean('okonkow', [])).toBeNull();
    });

    it('a word already in something held, a short word, a token or a phrase is left as typed', () => {
        expect(didYouMean('okonkwo', HELD)).toBeNull();
        // Inside a held name already (the start of "Pilot"): not a slip, nothing to correct.
        expect(didYouMean('pilo', ['Pilot'])).toBeNull();
        expect(didYouMean('an', HELD)).toBeNull();
        expect(didYouMean('type:ship okonkow', HELD)).toBe('type:ship okonkwo');
        expect(didYouMean('"okonkow wing"', HELD)).toBeNull();
        expect(didYouMean('x', HELD)).toBeNull();
    });

    it('one slip under six letters, two from six; a swap of two letters is one', () => {
        expect(editDistance('okonkow', 'okonkwo', 2)).toBe(1);
        expect(didYouMean('pilat', ['Pilot'])).toBe('Pilot');
        expect(didYouMean('pulat', ['Pilot'])).toBeNull();
        expect(didYouMean('salvxxe', ['Salvage'])).toBe('Salvage');
    });
});
