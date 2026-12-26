import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import { ServiceRequestStatus } from '../types';

// =============================================================================
// v16 — people through MemberChip on the remaining screens
// =============================================================================
// The last hand-drawn people: a name printed beside a hand-rolled avatar is the chip (the picture's name mark, the
// record link and the peek where the screen allows them, a plain chip inside a row whose click already does something),
// and a face drawn alone (a timeline's spine) is the kit's MemberAvatar. Each block renders the screen and reads the
// person back as the chip; undoing the screen's conversion turns it red.

const h = vi.hoisted(() => ({
    fmt: Object.assign((iso: string) => `at ${iso}`, { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
    currentUser: { id: 1, name: 'Viewer One', role: 'Admin', permissions: [] as string[] } as Record<string, unknown>,
    hrApplicants: [] as unknown[],
    hrInterviews: [] as unknown[],
    allUsers: [] as unknown[],
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.currentUser, refreshUser: vi.fn() }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrApplicants: h.hrApplicants, hrInterviews: h.hrInterviews, hrRead: { answered: true, applicants: true, interviews: true } }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ refreshMainState: vi.fn() }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ allUsers: h.allUsers }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn() } }));

const MissionLogTimeline = (await import('../components/views/operations/requests/MissionLogTimeline')).default;
const MyApplicationsTab = (await import('../components/views/hr/MyApplicationsTab')).default;
const BulkDemoteModal = (await import('../components/ui/BulkDemoteModal')).default;

afterEach(() => cleanup());

const person = (id: number, name: string, extra: Record<string, unknown> = {}) => ({
    id, name, avatarUrl: `/${id}.png`, role: 'Member', permissions: [], createdAt: '2026-01-01T00:00:00Z', ...extra,
});

/** The chip for a member id: its root carries the picture's name mark with the member's id. */
const chipFor = (root: ParentNode, id: number) => root.querySelector(`[data-member-chip][data-capture="name"][data-capture-member="${id}"]`);

describe('the mission log: the face on the spine is the kit\'s, the name carries its mark', () => {
    it('a member\'s entry draws the kit avatar and a marked name; the client\'s handle is marked; "System" is a word', () => {
        render(
            <MissionLogTimeline
                now={Date.parse('2026-11-21T10:00:00Z')}
                clientHandle="Tala_R"
                door="public_page"
                entries={[
                    { status: ServiceRequestStatus.Accepted, updatedAt: '2026-11-21T09:50:00Z', updatedBy: person(4, 'Kael Drexler') as never },
                    { status: ServiceRequestStatus.Triaged, updatedAt: '2026-11-21T09:40:00Z' },
                    { status: ServiceRequestStatus.Submitted, updatedAt: '2026-11-21T09:30:00Z' },
                ]}
            />,
        );
        const [kael, system, filing] = screen.getAllByTestId('log-entry');
        // The spine's face: the kit's avatar (lazy, falls back to two letters), not a bare <img>.
        expect(kael.querySelector('img')).toHaveAttribute('src', '/4.png');
        expect(kael.querySelector('img')).toHaveAttribute('loading', 'lazy');
        const name = within(kael).getByText('Kael Drexler');
        expect(name).toHaveAttribute('data-capture', 'name');
        expect(name).toHaveAttribute('data-capture-member', '4');
        expect(within(system).getByText('System')).not.toHaveAttribute('data-capture');
        const handle = within(filing).getByText('@Tala_R');
        expect(handle).toHaveAttribute('data-capture', 'name');
        expect(handle).not.toHaveAttribute('data-capture-member');
    });
});

describe('My Applications: the case officer and the interviewer are chips', () => {
    it('both tables and both phone lists draw the officer and the interviewer as the chip, never a hand-rolled avatar', () => {
        h.currentUser = { id: 30, name: 'Nova Reyes', role: 'Client', permissions: [] };
        h.hrApplicants = [{
            id: 'app-1', linkedUserId: 30, status: 'Screening', referralSource: 'WEBSITE_APPLICATION', createdAt: '2026-11-01T00:00:00Z',
            assignedRecruiter: person(9, 'Rhea Vance'),
        }];
        h.hrInterviews = [{
            id: 'int-1', applicationId: 'app-1', scheduledAt: '2026-11-25T18:00:00Z', template: { name: 'First talk' },
            interviewer: person(11, 'Osei Kade'),
        }];
        const { container } = render(<MyApplicationsTab />);
        // The md table and the phone list each name them once.
        expect(container.querySelectorAll('[data-member-chip][data-capture-member="9"]')).toHaveLength(2);
        expect(container.querySelectorAll('[data-member-chip][data-capture-member="11"]')).toHaveLength(2);
        expect(chipFor(container, 9)).toHaveTextContent('Rhea Vance');
        expect(chipFor(container, 11)).toHaveTextContent('Osei Kade');
        // Every face on the page is inside a chip.
        for (const img of container.querySelectorAll('img')) expect(img.closest('[data-member-chip]')).not.toBeNull();
    });
});

describe('Bulk demote: each member is the chip, with no link inside a row that toggles', () => {
    it('the pick list and the confirm list draw the chip; a click on the row still picks the member', () => {
        h.currentUser = { id: 1, name: 'Admin One', role: 'Admin', permissions: [] };
        h.allUsers = [
            person(1, 'Admin One', { role: 'Admin' }),
            person(5, 'Pilot Five', { rank: { id: 1, name: 'Ensign', sortOrder: 1 }, unit: { id: 2, name: 'Salvage' } }),
        ];
        render(<BulkDemoteModal memberCount={12} memberLimit={10} onClose={() => {}} />);
        const chip = chipFor(document.body, 5)!;
        expect(chip).not.toBeNull();
        expect(chip).toHaveAttribute('data-member-chip', 'row');
        // The row's second line keeps what the screen showed: the tier, the rank and the unit.
        expect(chip).toHaveTextContent('Member · Ensign · Salvage');
        expect(chip.closest('li')!.querySelector('a')).toBeNull();
        fireEvent.click(chip.closest('li')!);
        expect(chip.closest('li')!.querySelector('input[type="checkbox"]')).toBeChecked();
        fireEvent.click(screen.getByRole('button', { name: /Review/ }));
        const confirm = [...document.querySelectorAll('[data-member-chip="inline"][data-capture-member="5"]')];
        expect(confirm).toHaveLength(1);
        expect(confirm[0]).toHaveTextContent('Pilot Five');
        expect(confirm[0].closest('li')!.querySelector('a')).toBeNull();
    });
});
