import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import type { DutyShiftWire, User } from '../types';
import { findColourLiterals } from '../eslint-rules/no-colour-literals.js';

// =============================================================================
// The MemberPicker around the member chip speaks the tokens
// =============================================================================
// Pass [#1g]: the emerald module accent goes; duty green is a status hue. The picker now draws its
// toolbar, its sort pills, its rows (selected or not, on duty, off duty and ask) and its off-duty
// section from the surface tokens: the selection is the accent.
//
// The REAL picker is rendered in each state and every class it drew is run through the colour-
// literal rule's own detector (eslint-rules/no-colour-literals.js), minus the one shared control it
// mounts and does not own (FilterPopover, recorded in the fold report).

const h = vi.hoisted(() => ({ members: [] as User[], shifts: [] as DutyShiftWire[] }));

vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        members: h.members,
        units: [{ id: 1, name: 'Wing' }],
        ranks: [{ id: 1, name: 'Captain', sortOrder: 1 }],
        shiftFor: (userId: number) => h.shifts.find((s) => s.userId === userId) ?? null,
    }),
}));

const MemberPicker = (await import('../components/shared/MemberPicker')).default;

const LIVE_END = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
const member = (id: number, name: string): User => ({
    id, name, avatarUrl: '', rsiHandle: name.toLowerCase().replace(/\s+/g, ''), role: 'Member', isDuty: false,
    permissions: [], createdAt: '', rank: { id: 1, name: 'Captain', sortOrder: 1 }, specializations: [],
} as unknown as User);
const shift = (userId: number): DutyShiftWire => ({
    id: `s${userId}`, userId, state: 'available', capability: null,
    startedAt: new Date(Date.now() - 60_000).toISOString(), endsAt: LIVE_END, toppedUpAt: null, endedAt: null, endedReason: null, clearedBy: null,
} as DutyShiftWire);

afterEach(cleanup);

/** Every class the picker drew, outside the shared FilterPopover it mounts. */
function literalsDrawn(root: HTMLElement): string[] {
    const popovers = Array.from(root.querySelectorAll('button'))
        .filter((b) => /^All (Units|Ranks)$|Unit|Rank/.test(b.textContent ?? '') && b.parentElement?.classList.contains('relative'))
        .map((b) => b.parentElement as HTMLElement)
        .filter((p) => p.querySelector('input[type="search"]') === null);
    const hits: string[] = [];
    for (const el of [root, ...Array.from(root.querySelectorAll<HTMLElement>('*'))]) {
        if (popovers.some((p) => p.contains(el))) continue;
        const cls = el.getAttribute('class') ?? '';
        for (const hit of findColourLiterals(cls) as Array<{ token: string }>) hits.push(hit.token);
    }
    return hits;
}

function seed() {
    h.members = [member(1, 'Ada Available'), member(2, 'Bea Bold'), member(3, 'Cal Offduty'), member(4, 'Dee Offduty')];
    h.shifts = [shift(1), shift(2)];
}

describe('the picker draws no palette colour of its own', () => {
    it('the toolbar, the sort pills (Match pressed) and the rows, with one row selected', () => {
        seed();
        const { container } = render(<MemberPicker assignedIds={new Set([2])} onToggle={async () => {}} matchKeyword="Escort" />);
        expect(screen.getByRole('button', { name: /match/i })).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getAllByRole('option')).toHaveLength(2);
        expect(literalsDrawn(container)).toEqual([]);
    });

    it('each sort pill pressed in turn', () => {
        seed();
        const { container } = render(<MemberPicker assignedIds={new Set()} onToggle={async () => {}} />);
        for (const name of ['Rank', 'Name']) {
            fireEvent.click(screen.getByRole('button', { name }));
            expect(screen.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true');
            expect(literalsDrawn(container)).toEqual([]);
        }
    });

    it('the off-duty section: the hint with Focus search, then the off-duty rows', async () => {
        seed();
        const { container } = render(<MemberPicker assignedIds={new Set()} onToggle={async () => {}} />);
        fireEvent.click(screen.getByRole('button', { name: /off duty \(/i }));
        expect(screen.getByRole('button', { name: /focus search/i })).toBeInTheDocument();
        // Off the console's Bring on (`listOffDuty`), the open section stays a header and a bounded list under the on-duty one.
        expect(screen.getByTestId('off-duty-section')).toHaveClass('shrink-0');
        expect(screen.getByTestId('off-duty-list')).toHaveClass('max-h-64');
        expect(literalsDrawn(container)).toEqual([]);
        fireEvent.change(screen.getByPlaceholderText(/search by name/i), { target: { value: 'Offduty' } });
        await waitFor(() => expect(screen.getAllByTestId('off-duty-row')).toHaveLength(2));
        expect(literalsDrawn(container)).toEqual([]);
    });

    it('the ask rows and the empty on-duty list', async () => {
        h.members = [member(3, 'Cal Offduty')];
        h.shifts = [];
        const { container } = render(
            <MemberPicker assignedIds={new Set()} onToggle={async () => {}} offDutyMode="ask" onAsk={async () => {}} askedIds={new Set()} />,
        );
        fireEvent.change(screen.getByPlaceholderText(/search by name/i), { target: { value: 'Cal' } });
        await waitFor(() => expect(screen.getAllByTestId('ask-row')).toHaveLength(1));
        expect(literalsDrawn(container)).toEqual([]);
    });
});
