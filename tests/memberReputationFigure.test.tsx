import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import RecordBand from '../components/views/personnel/record/RecordBand';
import { recordFor } from './fixtures/memberRecordPayload';
import type { PersonnelRecord } from '../types';

// =============================================================================
// MEMBER REPUTATION on your own record, the strip's last figure (w6), behaviour
// =============================================================================
// The server sends the key on your own record alone (tests/memberReputationPrivate.test.ts): a number, or null for a failed read.
// The screen draws what it was sent and never makes a 0 of a failure.

const band = (over: Partial<PersonnelRecord>) => render(<RecordBand record={recordFor(11, 'Kael Drexler', over)} timeZone="UTC" />);
const cell = () => document.querySelector('[data-band-cell="reputation"]') as HTMLElement | null;

afterEach(cleanup);

describe('the figure', () => {
    it('your total, "Visible only to you", the third figure after Operations and Requests', () => {
        band({ memberReputation: 1430, counts: { requests: { state: 'ok', data: 4 }, operations: { state: 'ok', data: 2 }, certifications: 1, commendations: 1 } });
        expect(within(cell()!).getByText('Member reputation')).toBeInTheDocument();
        expect(within(cell()!).getByText('1,430')).toBeInTheDocument();
        expect(within(cell()!).getByText('Visible only to you')).toBeInTheDocument();
        const keys = Array.from(document.querySelectorAll('[data-band-cell]')).map((c) => c.getAttribute('data-band-cell'));
        expect(keys).toEqual(['operations', 'requests', 'reputation']);
    });

    it('a failed read says Unavailable, never 0', () => {
        band({ memberReputation: null });
        expect(within(cell()!).getByText('Unavailable')).toBeInTheDocument();
        expect(cell()!.textContent).not.toMatch(/\b0\b/);
    });

    it('nothing awarded yet reads as every count here does, no zero on a person', () => {
        band({ memberReputation: 0 });
        expect(within(cell()!).getByText('None')).toBeInTheDocument();
        expect(cell()!.textContent).not.toMatch(/\b0\b/);
    });

    it("someone else's record has no key, so no cell and no words about it", () => {
        band({});
        expect(cell()).toBeNull();
        expect(screen.queryByText('Visible only to you')).toBeNull();
        expect(screen.queryByText('Member reputation')).toBeNull();
    });
});
