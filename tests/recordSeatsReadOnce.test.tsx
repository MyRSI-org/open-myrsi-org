import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup, within, fireEvent } from '@testing-library/react';
import { recordFor, recordFetch } from './fixtures/memberRecordPayload';
import type { PersonnelRecord } from '../types';

// =============================================================================
// Your own record's Overview reads your Government seats (`gov_member_seats`) ONCE, shared by the two parts that draw them;
// Posts held (when the postings carry an open Government seat) and From your offices (when an office gives you a permission).
// Before, each part made its own identical read, so an office holder's Overview sent two.
//
// Measured with the real MemberRecord, OverviewPanel and both parts, every request seen at the fetch:
//   - an office holder with a seat in the postings: gov_member_seats sent 1, was 2; both parts draw from it;
//   - each part alone keeps its own gate: postings with a seat and no office grant, 1; an office grant with no seat in the
//     postings, 1, and Posts held draws no seat it did not ask for; neither, 0;
//   - a failed read says so in both parts, and Try again in either reads once more.
// =============================================================================

const ID = 5;
const h = vi.hoisted(() => ({ officePermissions: [] as string[] }));

vi.mock('../contexts/DataCoreContext', () => ({ useMemberUpdates: () => undefined, useOfficeGrantUpdates: () => undefined }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 5, name: 'Pilot Five', role: 'Member', roleId: 2, permissions: ['gov:view'], officePermissions: h.officePermissions, officeGrantsUntil: null },
        hasPermission: (p: string) => p === 'gov:view',
    }),
    useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: [], dutyMode: 'off', shiftFor: () => null }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ setIsManageSpecializationsModalOpen: vi.fn() }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ MemberAvatar: () => <span data-avatar="" />, default: ({ person }: { person?: { name: string } | null }) => <span>{person?.name ?? ''}</span> }));

const MemberRecord = (await import('../components/views/personnel/record/MemberRecord')).default;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const SEAT = { holderId: 100, office: { id: 10, name: 'Treasurer', abolished: false }, branchName: 'Executive', startedAt: '2026-07-01T00:00:00Z', termEndsAt: null };
const OFFICE = {
    office: { id: 10, name: 'Treasurer' },
    carries: { powers: {}, namedGrants: ['finance:approve'], apex: true, grants: { state: 'ok', data: { on: true, inForce: ['finance:approve'] } }, grantLabels: { state: 'ok', data: { 'finance:approve': 'Approve payments' } } },
};

let seatsFail = false;
function serve(rec: PersonnelRecord, calls: string[]) {
    const records = recordFetch({ [ID]: rec }, calls);
    return async (input: RequestInfo | URL): Promise<Response> => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes('subset=gov_member_seats')) {
            calls.push(url);
            return seatsFail ? json({ message: 'Database Error' }, 500) : json({ seats: [SEAT] });
        }
        if (url.includes('subset=gov_office')) {
            calls.push(url);
            return json(OFFICE);
        }
        return records(input);
    };
}

/** Your own record; `seat` puts an open Government seat in the postings the server sent. */
const ownRecord = (seat: boolean): PersonnelRecord => {
    const base = recordFor(ID, 'Pilot Five', { isSelf: true });
    return seat ? {
        ...base,
        positions: { state: 'ok', data: [
            { kind: 'government', id: 100, organizationId: 'o', userId: ID, positionId: 10, positionName: 'Treasurer', startedAt: '2026-07-01T00:00:00Z', endedAt: null },
        ] },
    } as PersonnelRecord : base;
};

async function show(rec: PersonnelRecord) {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(serve(rec, calls)));
    render(<MemberRecord userId={ID} historyOpeners={{ office: vi.fn() }} />);
    await screen.findByRole('heading', { level: 2, name: rec.subject.name });
    return calls;
}
const seatReads = (calls: string[]) => calls.filter((u) => u.includes('subset=gov_member_seats'));
const posts = () => document.querySelector('[data-record-section="record-posts"]') as HTMLElement;
const grants = () => document.querySelector('[data-record-section="record-office-grants"]') as HTMLElement | null;
const settle = () => new Promise<void>((r) => { setTimeout(r, 30); });

beforeEach(() => {
    h.officePermissions = [];
    seatsFail = false;
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('your own record reads your seats once', () => {
    it('an office holder with a seat in the postings: one gov_member_seats (was two), and both parts draw from it', async () => {
        h.officePermissions = ['finance:approve'];
        const calls = await show(ownRecord(true));
        await waitFor(() => expect(within(posts()).getByTestId('post-office-link')).toHaveTextContent('Treasurer'));
        await waitFor(() => expect(within(grants()!).getByTestId('office-grant-source')).toHaveTextContent('Given by Treasurer'));
        await settle();
        expect(seatReads(calls)).toEqual([expect.stringContaining(`gov_member_seats&id=${ID}`)]);
    });

    it('a seat in the postings and no office grant: one read, Posts held draws it, no office grants part', async () => {
        const calls = await show(ownRecord(true));
        await waitFor(() => expect(within(posts()).getByTestId('post-office-link')).toHaveTextContent('Treasurer'));
        await settle();
        expect(seatReads(calls)).toHaveLength(1);
        expect(grants()).toBeNull();
    });

    it('an office grant with no seat in the postings: one read for From your offices, and Posts held draws no seat it did not ask for', async () => {
        h.officePermissions = ['finance:approve'];
        const calls = await show(ownRecord(false));
        await waitFor(() => expect(within(grants()!).getByTestId('office-grant-source')).toHaveTextContent('Given by Treasurer'));
        await settle();
        expect(seatReads(calls)).toHaveLength(1);
        expect(within(posts()).queryByTestId('post-office-link')).toBeNull();
        expect(within(posts()).queryByTestId('posts-gov-unavailable')).toBeNull();
    });

    it('neither: nothing is read', async () => {
        const calls = await show(ownRecord(false));
        await settle();
        expect(seatReads(calls)).toEqual([]);
    });

    it('a failed read says so in both parts (never None yet), and Try again in either reads once more', async () => {
        h.officePermissions = ['finance:approve'];
        seatsFail = true;
        const calls = await show(ownRecord(true));
        await within(posts()).findByTestId('posts-gov-unavailable');
        await within(grants()!).findByTestId('office-grant-unplaced');
        expect(seatReads(calls)).toHaveLength(1);
        seatsFail = false;
        fireEvent.click(within(within(posts()).getByTestId('posts-gov-unavailable')).getByRole('button'));
        await waitFor(() => expect(within(posts()).getByTestId('post-office-link')).toHaveTextContent('Treasurer'));
        expect(seatReads(calls)).toHaveLength(2);
    });
});
