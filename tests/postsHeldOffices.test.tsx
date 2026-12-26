import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { recordFor, recordFetch } from './fixtures/memberRecordPayload';
import type { PersonnelRecord } from '../types';

// =============================================================================
// The member record's Posts held carries the member's Government seats, each linked to its office record.
//   - read live (gov_member_seats) only when the postings the server sent carry an open Government seat (the record lists
//     those only while Government is on and the viewer holds gov:view), so a seat past its recorded term or in an
//     abolished office is never drawn as held;
//   - each post links its office record by ADDRESS (the Government shell decides who may open it); the link is drawn
//     only where the mount offers the opener (a viewer who may open Government), plain text otherwise;
//   - a seats read that failed says so in its place, never "None yet".
// =============================================================================

const ID = 11;
vi.mock('../contexts/DataCoreContext', () => ({ useMemberUpdates: () => undefined }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Pilot Five', role: 'Member', roleId: 2, permissions: [] }, hasPermission: () => false }),
    useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [], dutyMode: 'off', shiftFor: () => null }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ setIsManageSpecializationsModalOpen: vi.fn() }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ MemberAvatar: () => <span data-avatar="" />, default: ({ person }: { person?: { name: string } | null }) => <span>{person?.name ?? ''}</span> }));

const MemberRecord = (await import('../components/views/personnel/record/MemberRecord')).default;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const SEAT = { holderId: 100, office: { id: 10, name: 'Senator', abolished: false }, branchName: 'Senate', startedAt: '2026-07-01T00:00:00Z', termEndsAt: '2026-12-01T00:00:00Z' };

/** The record, and the seats read answered by `seats` ('fail' a 500); every call recorded. */
function serve(rec: PersonnelRecord, seats: unknown, calls: string[]) {
    const records = recordFetch({ [ID]: rec }, calls);
    return async (input: RequestInfo | URL): Promise<Response> => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes('subset=gov_member_seats')) {
            calls.push(url);
            return seats === 'fail' ? json({ message: 'Database Error' }, 500) : json(seats);
        }
        return records(input);
    };
}
const withGovSeat = (endedAt: string | null = null) => {
    const base = recordFor(ID, 'Ann Able');
    return {
        ...base,
        positions: { state: 'ok', data: [
            { kind: 'hr', id: 1, organizationId: 'o', userId: ID, positionId: 7, positionName: 'Rescue Pilot', startedAt: '2025-05-01T00:00:00Z', endedAt: null },
            { kind: 'government', id: 100, organizationId: 'o', userId: ID, positionId: 10, positionName: 'Senator', startedAt: '2026-07-01T00:00:00Z', endedAt },
        ] },
    } as PersonnelRecord;
};
const card = () => document.querySelector('[data-record-section="record-posts"]') as HTMLElement;
async function show(rec: PersonnelRecord, seats: unknown, props: Partial<React.ComponentProps<typeof MemberRecord>> = {}) {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(serve(rec, seats, calls)));
    render(<MemberRecord userId={ID} {...props} />);
    await screen.findByRole('heading', { level: 2, name: rec.subject.name });
    return calls;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Posts held: the Government seats', () => {
    it('a live seat is a post held, linked to its office record by address; the opener is the mount\'s', async () => {
        const office = vi.fn();
        const calls = await show(withGovSeat(), { seats: [SEAT] }, { historyOpeners: { office } });
        const link = await within(card()).findByTestId('post-office-link');
        expect(link).toHaveTextContent('Senator');
        expect(link).toHaveAttribute('href', '?view=government&page=overview&office=10');
        // The branch and the day it began on one quiet line under the name, which wraps whole (never cut).
        expect(within(card()).getByTestId('post-office-facts')).toHaveTextContent('Senate · since 1 Jul 2026');
        expect(link.className).not.toContain('truncate');
        // The HR post and the seat: two posts held.
        expect(within(card()).getByText('Rescue Pilot')).toBeInTheDocument();
        fireEvent.click(link);
        expect(office).toHaveBeenCalledWith(10);
        expect(calls.filter((u) => u.includes('gov_member_seats'))).toHaveLength(1);
        expect(calls.find((u) => u.includes('gov_member_seats'))).toContain(`id=${ID}`);
    });

    it('without the opener (a viewer who may not open Government) the post is plain text, never a dead link', async () => {
        await show(withGovSeat(), { seats: [SEAT] });
        await waitFor(() => expect(card()).toHaveTextContent('Senator'));
        expect(within(card()).queryByTestId('post-office-link')).toBeNull();
        expect(within(card()).queryByRole('link')).toBeNull();
    });

    it('a seat past its term or in an abolished office (the live read leaves it out) is not drawn as held', async () => {
        const calls = await show(withGovSeat(), { seats: [] }, { historyOpeners: { office: vi.fn() } });
        await waitFor(() => expect(calls.some((u) => u.includes('gov_member_seats'))).toBe(true));
        await waitFor(() => expect(card()).not.toHaveTextContent('Senator'));
        expect(within(card()).getByText('Rescue Pilot')).toBeInTheDocument();
    });

    it('no open Government seat on the record: nothing is read', async () => {
        const calls = await show(withGovSeat('2026-08-01T00:00:00Z'), { seats: [SEAT] });
        await waitFor(() => expect(card()).toHaveTextContent('Rescue Pilot'));
        expect(calls.some((u) => u.includes('gov_member_seats'))).toBe(false);
        expect(card()).not.toHaveTextContent('Senator');
    });

    it('while the seats are read, Posts held claims nothing: no "None yet", no count', async () => {
        const base = withGovSeat();
        const only = { ...base, subject: { ...base.subject, positions: [], rank: null } } as PersonnelRecord;
        const records = recordFetch({ [ID]: only }, []);
        // The seats read never answers.
        vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
            return url.includes('subset=gov_member_seats') ? new Promise<Response>(() => undefined) : records(input);
        }));
        render(<MemberRecord userId={ID} />);
        await screen.findByRole('heading', { level: 2, name: only.subject.name });
        await waitFor(() => expect(within(card()).getByTestId('posts-gov-reading')).toBeInTheDocument());
        expect(card()).not.toHaveTextContent('None yet');
        expect(card().querySelector('[aria-label="0"]')).toBeNull();
    });

    it('a seats read that failed says so in its place, never "None yet"', async () => {
        await show(withGovSeat(), 'fail');
        expect(await within(card()).findByTestId('posts-gov-unavailable')).toHaveTextContent("Government posts couldn't be read.");
        expect(card()).not.toHaveTextContent('None yet');
    });
});
