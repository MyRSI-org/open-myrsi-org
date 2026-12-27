import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import CaseRow from '../components/views/search/rows/CaseRow';
import PartnerRow from '../components/views/search/rows/PartnerRow';
import type { SearchHit } from '../lib/search/kinds';

// =============================================================================
// The case and partner rows on the page. A row shows every field it is matched on (the second rule): a case its
// subject's name and handle and the opening, a partner its name and code; the tag names a case, one of the member's own
// requests, a partner or an open request.
// =============================================================================

const base = { at: null, rung: 3 as const, why: 'Word match', mine: false };

describe('the case row', () => {
    it("a case: the subject's name, their handle in the mono face, the opening on its line, tagged Case", () => {
        const hit: SearchHit = { ...base, id: 'c1', kind: 'case', title: 'Mina Tran', mono: 'KestrelMina', sub: 'Application · Open · Kestrel pilot', link: '?view=people-ops&case=c1', status: 'Open' };
        render(<CaseRow hit={hit} selected={false} onOpen={() => undefined} />);
        expect(screen.getByText('Mina Tran')).toBeTruthy();
        expect(screen.getByText('KestrelMina').className).toContain('font-mono');
        expect(screen.getByText('Application · Open · Kestrel pilot')).toBeTruthy();
        expect(screen.getByText('Case')).toBeTruthy();
    });

    it('one of the member\'s own requests: what they asked, tagged Your request', () => {
        const hit: SearchHit = { ...base, id: 'c2', kind: 'case', title: 'Kestrel pilot · Flight', sub: 'Application · Open', link: '?view=me&tab=requests', status: 'Open' };
        render(<CaseRow hit={hit} selected={false} onOpen={() => undefined} />);
        expect(screen.getByText('Kestrel pilot · Flight')).toBeTruthy();
        expect(screen.getByText('Your request')).toBeTruthy();
    });
});

describe('the partner row', () => {
    it('its name and its code in the mono face, its standing on its line, tagged Partner; an open request tagged Request', () => {
        const hit: SearchHit = { ...base, id: 'p1', kind: 'partner', title: 'Falcon Group', mono: 'KESTREL9', sub: 'Rival', link: '?view=alliances&partner=p1', status: 'Rival' };
        const { unmount } = render(<PartnerRow hit={hit} selected={false} onOpen={() => undefined} />);
        expect(screen.getByText('Falcon Group')).toBeTruthy();
        expect(screen.getByText('KESTREL9').className).toContain('font-mono');
        expect(screen.getByText('Rival')).toBeTruthy();
        expect(screen.getByText('Partner')).toBeTruthy();
        unmount();
        render(<PartnerRow hit={{ ...hit, sub: 'Outgoing request · requested Allied', status: 'Pending' }} selected={false} onOpen={() => undefined} />);
        expect(screen.getByText('Request')).toBeTruthy();
    });
});
