import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';

// =============================================================================
// Granted is visibly different from held
// =============================================================================
//   - the member's OWN record (From your offices): what reaches them only through an office, from their own session's
//     `officePermissions` / `officeGrantsUntil`, each with its words, the office it comes through (their own seats) and
//     until when; nothing drawn and nothing read when no office gives them anything, or on anyone else's record; a seat or
//     office it could not read keeps the permission's line, says it could not tell which office, and offers Try again;
//   - another member's Manage tab (From offices, admin:config:roles): the same lines from `member_office_grants`,
//     drawn only when something reaches them or the read failed; as the tab's only block, "nothing reaches them" only
//     on a read that succeeded, Government or the switch off said; read again on a user_update and when the tab is
//     shown again.
//   - "Given by <office> until <day>" in words, the office a link to its record where the viewer may open it, no
//     permission code on a record.
// =============================================================================

const SOON = '2026-11-04T00:00:00.000Z';
const LATER = '2027-01-10T00:00:00.000Z';

const h = vi.hoisted(() => ({
    me: { id: 5, officePermissions: [] as string[], officeGrantsUntil: null as string | null },
    reads: new Map<string, () => unknown>(),
    log: [] as string[],
    watched: [] as Array<{ userId: number | null; onUpdate: () => void; onBulk?: () => void }>,
    grantEars: [] as Array<() => void>,
}));

// The member's realtime ears (the real hook is a no-op outside a DataCoreProvider): captured so a test can ring them.
vi.mock('../contexts/DataCoreContext', () => ({
    useMemberUpdates: (userId: number | null, onUpdate: () => void, onBulk?: () => void) => {
        h.watched.push({ userId, onUpdate, onBulk });
    },
    // DataCoreContext rings these on a user_update that names nobody ({ self: true }, bulk); tests/officeGrantsClientRefresh
    // drives the real provider end to end.
    useOfficeGrantUpdates: (onChange: () => void) => { h.grantEars.push(onChange); },
}));

vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            h.log.push(q);
            const answer = h.reads.get(q);
            if (!answer) throw Object.assign(new Error(`no read for ${q}`), { status: 500 });
            return answer();
        },
    },
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: h.me.id, permissions: ['gov:view', ...h.me.officePermissions], officePermissions: h.me.officePermissions, officeGrantsUntil: h.me.officeGrantsUntil } }),
}));

const OfficeGrantsSection = (await import('../components/views/personnel/record/OfficeGrantsSection')).default;
const OfficeGrantsManageBlock = (await import('../components/views/personnel/record/OfficeGrantsManageBlock')).default;

const office = (id: number, name: string, inForce: string[], labels: Record<string, string>) => ({
    office: { id, name },
    carries: { powers: {}, namedGrants: inForce, apex: true, grants: { state: 'ok', data: { on: true, inForce } }, grantLabels: { state: 'ok', data: labels } },
});

beforeEach(() => {
    h.me = { id: 5, officePermissions: ['qm:manage', 'warehouse:manage'], officeGrantsUntil: SOON };
    h.log = [];
    h.watched = [];
    h.grantEars = [];
    h.reads = new Map(Object.entries({
        'gov_member_seats&id=5': () => ({ seats: [
            { holderId: 1, office: { id: 10, name: 'Quartermaster-General', abolished: false }, branchName: 'Executive', startedAt: '2026-01-01T00:00:00Z', termEndsAt: SOON },
            { holderId: 2, office: { id: 11, name: 'Treasurer', abolished: false }, branchName: 'Executive', startedAt: '2026-01-01T00:00:00Z', termEndsAt: null },
        ] }),
        'gov_office&id=10': () => office(10, 'Quartermaster-General', ['qm:manage'], { 'qm:manage': 'Run the armoury' }),
        'gov_office&id=11': () => office(11, 'Treasurer', ['warehouse:manage'], { 'warehouse:manage': 'Approve withdrawals' }),
    }));
});
afterEach(() => cleanup());

const line = (perm: string) => document.querySelector(`[data-office-grant="${perm}"]`) as HTMLElement | null;

describe('From your offices (your own record)', () => {
    it('each permission an office gives you: its words, the office that gives it and until when (open-ended: while you hold it)', async () => {
        render(<OfficeGrantsSection memberId={5} timeZone="UTC" />);
        await waitFor(() => expect(line('qm:manage')).toHaveTextContent('Given by Quartermaster-General until 4 Nov 2026'));
        expect(line('qm:manage')).toHaveTextContent('Run the armoury');
        // No permission code on a record (the console shows codes; the record speaks in words).
        expect(line('qm:manage')?.textContent).not.toContain('qm:manage');
        expect(line('warehouse:manage')).toHaveTextContent('Approve withdrawals');
        expect(line('warehouse:manage')).toHaveTextContent('Given by Treasurer while you hold it');
        expect(document.body.textContent).not.toContain('Your role gives you everything else.');
        // Without a way to open Government, the office is named, never a link.
        expect(screen.queryByTestId('office-grant-office-link')).toBeNull();
    });

    it('each office links its record where the viewer may open it (the record mount\'s opener)', async () => {
        const openOffice = vi.fn();
        render(<OfficeGrantsSection memberId={5} timeZone="UTC" openOffice={openOffice} />);
        await waitFor(() => expect(line('qm:manage')).toHaveTextContent('Given by Quartermaster-General'));
        const link = line('qm:manage')!.querySelector('a') as HTMLAnchorElement;
        expect(link).toHaveTextContent('Quartermaster-General');
        expect(link.getAttribute('href')).toBe('?view=government&page=overview&office=10');
        fireEvent.click(link);
        expect(openOffice).toHaveBeenCalledWith(10);
    });

    it('nothing is drawn and nothing read when no office gives you anything', async () => {
        h.me.officePermissions = [];
        const { container } = render(<OfficeGrantsSection memberId={5} timeZone="UTC" />);
        await Promise.resolve();
        expect(container.textContent).toBe('');
        expect(h.log).toEqual([]);
    });

    it('never on another member’s record: nothing drawn, nothing read', async () => {
        const { container } = render(<OfficeGrantsSection memberId={6} timeZone="UTC" />);
        await Promise.resolve();
        expect(container.textContent).toBe('');
        expect(h.log).toEqual([]);
    });

    it('a seat or office it could not read keeps the line, says it could not tell which office, and offers Try again', async () => {
        h.reads.set('gov_office&id=11', () => { throw Object.assign(new Error('down'), { status: 500 }); });
        render(<OfficeGrantsSection memberId={5} timeZone="UTC" />);
        await waitFor(() => expect(screen.getByTestId('office-grant-unplaced')).toHaveTextContent("Couldn't check which office gives each one."));
        expect(line('qm:manage')).toHaveTextContent('Given by Quartermaster-General');
        // The session still says it reaches them: the line stands, with the session's own end date.
        expect(line('warehouse:manage')).toHaveTextContent('Given by an office you hold until 4 Nov 2026');
        h.reads.set('gov_office&id=11', () => office(11, 'Treasurer', ['warehouse:manage'], { 'warehouse:manage': 'Approve withdrawals' }));
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(line('warehouse:manage')).toHaveTextContent('Given by Treasurer'));
    });

    it('a permission two seats give holds until the later one ends', async () => {
        h.reads.set('gov_office&id=11', () => office(11, 'Treasurer', ['warehouse:manage', 'qm:manage'], { 'qm:manage': 'Run the armoury' }));
        h.reads.set('gov_member_seats&id=5', () => ({ seats: [
            { holderId: 1, office: { id: 10, name: 'Quartermaster-General', abolished: false }, branchName: null, startedAt: '2026-01-01T00:00:00Z', termEndsAt: SOON },
            { holderId: 2, office: { id: 11, name: 'Treasurer', abolished: false }, branchName: null, startedAt: '2026-01-01T00:00:00Z', termEndsAt: LATER },
        ] }));
        render(<OfficeGrantsSection memberId={5} timeZone="UTC" />);
        await waitFor(() => expect(line('qm:manage')).toHaveTextContent('Given by Quartermaster-General and Treasurer until 10 Jan 2027'));
    });
});

describe('From offices (another member’s Manage tab)', () => {
    const answer = (over: Record<string, unknown> = {}) => ({ userId: 41, grantsEnabled: true, governmentOn: true, grants: [
        { permission: 'warehouse:manage', label: 'Approve withdrawals', offices: [{ id: 11, name: 'Treasurer', until: SOON }] },
    ], ...over });

    it('names what reaches them only through an office, with the office and until when', async () => {
        h.reads.set('member_office_grants&id=41', () => answer());
        render(<OfficeGrantsManageBlock memberId={41} memberName="River" timeZone="UTC" />);
        await waitFor(() => expect(line('warehouse:manage')).toHaveTextContent('Approve withdrawals'));
        expect(screen.getByTestId('manage-office-grant-source')).toHaveTextContent('Given by Treasurer until 4 Nov 2026');
        expect(line('warehouse:manage')?.textContent).not.toContain('warehouse:manage');
    });

    it('beside other blocks: drawn only when something reaches them (nothing for "none", the switch off or Government off)', async () => {
        for (const over of [{ grants: [] }, { grantsEnabled: false, grants: [] }, { governmentOn: false, grants: [] }]) {
            h.reads.set('member_office_grants&id=41', () => answer(over));
            const { container } = render(<OfficeGrantsManageBlock memberId={41} memberName="River" timeZone="UTC" />);
            await waitFor(() => expect(h.log).toContain('member_office_grants&id=41'));
            await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
            expect(container.textContent).toBe('');
            cleanup();
            h.log = [];
        }
    });

    it('as the tab\'s only block: "nothing reaches them" only on a read that succeeded; off states said', async () => {
        h.reads.set('member_office_grants&id=41', () => answer({ grants: [] }));
        render(<OfficeGrantsManageBlock memberId={41} memberName="River" timeZone="UTC" alone />);
        expect(await screen.findByTestId('manage-office-grants-none')).toHaveTextContent('Nothing reaches River through an office');
        cleanup();
        h.reads.set('member_office_grants&id=41', () => answer({ governmentOn: false, grants: [] }));
        render(<OfficeGrantsManageBlock memberId={41} memberName="River" timeZone="UTC" alone />);
        expect(await screen.findByTestId('manage-office-grants-off')).toHaveTextContent('Government is off');
    });

    it('reads again on a user_update naming the member, on one naming nobody (a policy save) and when the tab is shown again', async () => {
        let grants = answer({ grants: [] });
        h.reads.set('member_office_grants&id=41', () => grants);
        render(<OfficeGrantsManageBlock memberId={41} memberName="River" timeZone="UTC" alone />);
        expect(await screen.findByTestId('manage-office-grants-none')).toBeInTheDocument();
        const ears = h.watched.filter((w) => w.userId === 41);
        expect(ears.length).toBeGreaterThan(0);
        const reads = () => h.log.filter((q) => q === 'member_office_grants&id=41').length;
        // A policy save in another tab names nobody ({ self: true }): the office-grant ear. The stale "nothing" gives way.
        expect(h.grantEars.length).toBeGreaterThan(0);
        grants = answer();
        await act(async () => { h.grantEars[h.grantEars.length - 1](); });
        await waitFor(() => expect(line('warehouse:manage')).toHaveTextContent('Approve withdrawals'));
        const afterBulk = reads();
        await act(async () => { ears[ears.length - 1].onUpdate(); });
        await waitFor(() => expect(reads()).toBeGreaterThan(afterBulk));
        const afterNamed = reads();
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
        await waitFor(() => expect(reads()).toBeGreaterThan(afterNamed));
    });

    it('a read that failed says so with Try again, never "nothing"', async () => {
        render(<OfficeGrantsManageBlock memberId={41} memberName="River" timeZone="UTC" />);
        // Beside other blocks too: a failed read is said, never hidden as if nothing reached them.
        expect(await screen.findByTestId('manage-office-grants-unavailable')).toHaveTextContent("Couldn't check what their offices give them.");
        expect(screen.queryByTestId('manage-office-grants-none')).toBeNull();
    });
});
