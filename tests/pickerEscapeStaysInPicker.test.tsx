import React, { useState } from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, createEvent } from '@testing-library/react';
import type { DutyShiftWire, User } from '../types';

// An Esc in a picker's search closed the whole dialog around it (Bring on, Crew, Open a case). A browser runs a dialog's
// cancel only for an Esc keydown nobody prevented, so the picker that uses the Esc to clear its search prevents it; an Esc
// in an empty search is left alone and still closes the dialog.

const h = vi.hoisted(() => ({ members: [] as User[], shifts: [] as DutyShiftWire[] }));

vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        members: h.members,
        units: [],
        ranks: [],
        shiftFor: (userId: number) => h.shifts.find((s) => s.userId === userId) ?? null,
        rosterState: 'loaded',
        usersMeta: { saturated: false },
        refreshRoster: vi.fn(async () => undefined),
    }),
}));

const MemberPicker = (await import('../components/shared/MemberPicker')).default;
const { MemberPick } = await import('../components/shared/MemberPick');

const member = (id: number, name: string): User => ({
    id, name, avatarUrl: '', rsiHandle: name.toLowerCase().replace(/\s+/g, ''), role: 'Member', isDuty: false,
    permissions: [], createdAt: '', rank: { id: 1, name: 'Captain', sortOrder: 1 }, specializations: [],
} as unknown as User);

afterEach(cleanup);

/** Presses Esc on `el` and answers whether the keydown was prevented (what keeps the dialog's cancel from running). */
function escPrevented(el: Element): boolean {
    const ev = createEvent.keyDown(el, { key: 'Escape', bubbles: true, cancelable: true });
    fireEvent(el, ev);
    return ev.defaultPrevented;
}

describe('Esc in a picker stays in the picker', () => {
    it('the Bring on / Crew picker: an Esc that clears the search is prevented; one in an empty search is not', () => {
        h.members = [member(1, 'Ada Able'), member(2, 'Bea Bold')];
        render(<MemberPicker assignedIds={new Set()} onToggle={async () => {}} />);
        const search = screen.getByRole('searchbox') as HTMLInputElement;
        search.focus();
        fireEvent.change(search, { target: { value: 'ada' } });
        expect(escPrevented(search)).toBe(true);
        expect(search.value).toBe('');
        search.focus();
        expect(escPrevented(search)).toBe(false);
    });

    it('the single-pick member field: the same', () => {
        function Harness() {
            const [v, setV] = useState<number | null>(null);
            return <MemberPick testId="who" members={[{ id: 1, name: 'Ada Able' }]} mayBeCut={false} exclude={[]} value={v} onPick={setV} />;
        }
        render(<Harness />);
        const search = within(screen.getByTestId('who')).getByRole('searchbox') as HTMLInputElement;
        fireEvent.change(search, { target: { value: 'zz' } });
        expect(escPrevented(search)).toBe(true);
        expect(search.value).toBe('');
        expect(escPrevented(search)).toBe(false);
    });
});
