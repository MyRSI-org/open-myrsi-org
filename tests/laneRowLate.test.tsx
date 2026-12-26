import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { OperationStatus, OperationType, type HydratedOperation } from '../types';
import LaneRow from '../components/views/operations/centre/LaneRow';

// =============================================================================
// rel-screen (release list, Screen): a late operation on Tonight (its start passed, not live) is told apart from the viewer's
// own row. It wore the warn tone, which is the Amber preset's own hue, so a late row read as the viewer's (the accent). It now
// says LATE on its countdown, as a live one says LIVE, in the risk tone; the viewer's own row keeps the accent and the word.
// =============================================================================

const NOW = Date.parse('2026-11-30T20:12:00Z');

const op = (over: Partial<HydratedOperation> = {}): HydratedOperation => ({
    id: 'op-late', name: 'Night patrol', ownerId: 7, organizationId: 'org-1', status: OperationStatus.Scheduled, type: OperationType.PvE,
    description: 'x', tracksUec: false, totalUec: 0, totalCosts: 0, payoutMode: 'equal', createdAt: '2026-11-20T10:00:00.000Z',
    updatedAt: '2026-11-20T10:00:00.000Z', isSpecial: false, clearanceLevel: 0, isTraining: false, limitingMarkers: [], participants: [],
    log: [], isJoint: false, commsPlan: [], viewer: { staff: false, deputy: false, onRoster: false },
    scheduledStart: '2026-11-30T20:00:00.000Z', scheduledEnd: '2026-11-30T22:00:00.000Z',
    seatSummary: { total: 4, claimed: 1, mine: null },
    ...over,
} as HydratedOperation);

const row = (o: HydratedOperation) => render(
    <LaneRow op={o} lane="tonight" now={NOW} timeZone="UTC" onOpen={() => undefined} onCta={() => undefined} />,
);

/** The wide row's countdown chip: the element holding the countdown words that is not the phone's second line. */
const chip = (words: RegExp) => screen.getAllByText(words).find((el) => !el.closest('.hidden'))!;

afterEach(cleanup);

describe('a late operation reads apart from the viewer\'s own row', () => {
    it('a start that has passed says LATE on its countdown, in the risk tone, never the warn tone', () => {
        row(op());
        const late = chip(/^LATE · T\+12M$/);
        expect(late.className).toContain('text-risk');
        expect(late.className).not.toContain('text-warn');
        const lateRow = screen.getByTestId('lane-row');
        expect(lateRow.querySelector('.text-warn')).toBeNull();
        expect(lateRow.querySelectorAll('.text-risk').length).toBeGreaterThan(0);
    });

    it('the viewer\'s own late row keeps the accent and still says LATE', () => {
        row(op({ seatSummary: { total: 4, claimed: 1, mine: { slotId: 3, label: 'Lead' } } }));
        const mine = chip(/^LATE · T\+12M$/);
        expect(mine.className).toContain('text-accent');
        expect(mine.className).not.toContain('text-risk');
    });

    it('a start still ahead says only its countdown, in no late tone', () => {
        row(op({ scheduledStart: '2026-11-30T20:30:00.000Z' }));
        expect(chip(/^T-18M$/).className).toContain('text-dim');
        expect(screen.queryByText(/LATE/)).toBeNull();
        expect(screen.getByTestId('lane-row').querySelector('.text-risk')).toBeNull();
    });

    it('a live operation says LIVE, never LATE', () => {
        row(op({ status: OperationStatus.Active, activeStartTime: '2026-11-30T20:05:00.000Z' }));
        expect(screen.queryByText(/LATE/)).toBeNull();
        expect(chip(/^LIVE · /).className).toContain('text-ok');
    });
});
