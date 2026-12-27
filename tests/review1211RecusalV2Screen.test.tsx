import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, waitFor } from '@testing-library/react';

// Its tier sat in two places only: the line under "A case exists" (`md:hidden`) and the Access column (hidden below lg),
// so between md and lg the row no longer said Sealed or Restricted. FIXED: the line under "Restricted case" keeps the
// tier until the Access column takes it at lg (`lg:hidden`). Red before the fix, green after.

vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(), getStateSubset: vi.fn() } }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [] }) }));

import CaseworkRegister from '../components/views/peopleOps/casework/CaseworkRegister';
import { landCaseworkPage } from '../components/views/peopleOps/peopleOpsClient';

const NOW = Date.parse('2026-10-18T12:00:00Z');
const HANDLE = `h1_${'2'.repeat(48)}`;
const page = landCaseworkPage({
    peopleCasework: [{ handle: HANDLE, withheld: true, sensitivity: 'sealed', createdAt: new Date(NOW - 9 * 86_400_000).toISOString() }],
    peopleCaseworkNext: null,
});
const rowsIn = () => Array.from(document.querySelectorAll('[data-casework-register] [role="rowgroup"]:last-of-type > [role="row"]'));

afterEach(cleanup);

describe('The plain withheld row between md and lg', () => {
    it('the tier is drawn somewhere from md up to lg (fixed)', async () => {
        render(<CaseworkRegister load={async () => page} now={NOW} canOpen={() => true} onOpen={vi.fn()} />);
        await waitFor(() => expect(rowsIn()).toHaveLength(1));
        const row = rowsIn()[0];
        expect(row.textContent).toContain('Restricted case');
        const holders = Array.from(row.querySelectorAll('*')).filter((el) => el.children.length === 0 && el.textContent === 'Sealed');
        expect(holders.length).toBeGreaterThan(0);
        // Hidden at md..lg when an ancestor inside the row carries md:hidden (hidden from md up) or max-lg:hidden (below lg).
        const hiddenAtMd = (el: Element) => {
            for (let n: Element | null = el; n && n !== row; n = n.parentElement) {
                const cls = n.className && typeof n.className === 'string' ? n.className.split(/\s+/) : [];
                if (cls.includes('md:hidden') || cls.includes('max-lg:hidden')) return true;
            }
            return false;
        };
        const shown = holders.filter((el) => !hiddenAtMd(el));
        expect(shown.length, holders.map((el) => el.outerHTML).join('\n')).toBeGreaterThan(0);
        // The line's copy gives way at lg, where the Access column draws the tier: once at every width.
        for (const el of shown) expect(el.closest('.lg\\:hidden'), el.outerHTML).not.toBeNull();
    });
});
