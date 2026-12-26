import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act, cleanup } from '@testing-library/react';

// =============================================================================
// The owner, 7 Dec 2026: advisories are managed on a subject's file the way its reports are. Issue advisory sits on the
// file's bar where the shell would offer it (warrant:create) and opens the same form on this subject; each advisory row on
// the assessment is the Advisories page's own (AdvisoryItem), its Amend, Rescind and Keep on warrant:manage with
// intel:view, hidden from everyone else. A Client never opens the file (tests/intelShell.test.tsx). Each rule fails if it is
// undone.
// =============================================================================

const h = vi.hoisted(() => ({
    answers: {} as Record<string, unknown>,
    calls: [] as string[],
    perms: new Set<string>(['intel:view']),
    act: vi.fn(),
    handle: null as string | null,
}));

vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            h.calls.push(q);
            const a = h.answers[q.split('&')[0]];
            return typeof a === 'function' ? (a as (q: string) => unknown)(q) : a;
        },
    },
}));
vi.mock('../components/views/intel/intelClient', async (importOriginal) => {
    const real = await importOriginal<typeof import('../components/views/intel/intelClient')>();
    return {
        ...real,
        intelAct: (action: string, payload: Record<string, unknown>) => h.act(action, payload),
        useIntelReader: () => ({
            reader: { id: 5, level: 3, held: [], bypass: false, board: false },
            ladder: [{ level: 0, name: 'Unrestricted' }, { level: 3, name: 'Confidential' }],
            markers: [],
            can: (p: string) => h.perms.has(p),
            ownHandle: h.handle,
        }),
    };
});
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [{ level: 0, name: 'Unrestricted' }, { level: 3, name: 'Confidential' }] }) }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((iso?: string | null) => String(iso ?? ''), { date: (iso?: string | null) => `D:${String(iso ?? '').slice(0, 10)}`, time: () => '02:41', prefs: {} });
    return { useFormatDate: () => fmt, useAuth: () => ({ hasPermission: (p: string) => h.perms.has(p), currentUser: h.handle === null ? null : { id: 5, rsiHandle: h.handle } }) };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn().mockResolvedValue(true) }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ person }: { person?: { name: string } }) => <span data-member-chip="">{person?.name}</span>,
    MemberAvatar: () => null,
}));
vi.mock('../components/shared/ui/surface/SubjectChip', () => ({ default: ({ subject }: { subject: { handle: string } }) => <span data-testid="subject-chip">{subject.handle}</span> }));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: { intel: { enabled: true } } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openIntel: vi.fn() }) }));

import SubjectFile from '../components/views/intel/SubjectFile';
import { inForceAdvisories, leadAdvisory } from '../components/views/intel/intelScreensModel';
import type { IntelAdvisoryRow, IntelSubjectFile } from '../lib/intelReads';

const SUBJ = '3f2a1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const NOW = Date.now();
const DAY = 86_400_000;
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const meta = { cap: 50, returned: 0, saturated: false, oldestIncludedAt: null };

const advisory = (over: Partial<IntelAdvisoryRow> = {}): IntelAdvisoryRow => ({
    id: 'ad1', subject: { id: SUBJ, kind: 'person', handle: 'DeadeyeDrayton' }, handle: 'DeadeyeDrayton', severity: 'high', instruction: 'Do not engage single-ship.',
    reason: 'Four reports at the L1 marker.', note: null, open: true, level: 0, markers: [], foreign: false, issuedBy: { id: 5, name: 'Cdr Vale', avatarUrl: null },
    sourceLabel: null, createdAt: iso(3 * DAY), reviewDueAt: iso(-60 * DAY), closedAt: null, closedReason: null, closedBy: null, own: true, ...over,
});
const file = (over: Partial<IntelSubjectFile> = {}): IntelSubjectFile => ({
    subject: { id: SUBJ, kind: 'person', handle: 'DeadeyeDrayton', createdAt: iso(70 * DAY) },
    assessment: { state: 'not_checked' } as unknown as IntelSubjectFile['assessment'], overrideBy: null, records: 0, above: 0,
    withheld: [], withheldMeta: meta, advisories: [], advisoriesMeta: meta, bulletins: [], bulletinsMeta: meta, tasks: [], tasksMeta: meta, watching: false, changes: [], aiRead: null, citedBy: null,
    ...over,
});

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const renderFile = (over: Partial<React.ComponentProps<typeof SubjectFile>> = {}) => render(
    <SubjectFile id={SUBJ} tab="assessment" onTab={() => undefined} onIndex={() => undefined} onTag={() => undefined} canWatch canManage={false} {...over} />,
);
const fileReads = () => h.calls.filter((q) => q.startsWith('intel_subject&')).length;
const rowOf = (id: string) => document.querySelector(`[data-advisory="${id}"]`) as HTMLElement;
const actsOf = (id: string) => within(rowOf(id).querySelector('[data-testid="intel-advisory-acts"]') as HTMLElement).queryAllByRole('button').map((b) => b.textContent);

beforeEach(() => {
    h.answers = {
        intel_subject: { intelSubject: file() },
        intel_subject_records: { intelSubjectRecords: [], intelSubjectRecordsNext: null },
    };
    h.calls = [];
    h.perms = new Set(['intel:view']);
    h.handle = null;
    h.act.mockReset();
    h.act.mockResolvedValue({});
});
afterEach(cleanup);

describe('Issue advisory on the file', () => {
    it('a warrant:create holder (where the shell offers it) has it on the bar and the form opens on this subject; nobody else has it', async () => {
        const { unmount } = renderFile();
        await settle();
        expect(screen.queryByTestId('subject-act-advisory')).toBeNull();
        unmount();
        h.perms = new Set(['intel:view', 'warrant:create']);
        renderFile({ canIssueAdvisory: true, onFile: () => undefined });
        await settle();
        const bar = document.querySelector('[data-page-bar-actions]') as HTMLElement;
        // Beside Raise bulletin's place, File report the primary last.
        expect(within(bar).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim())).toEqual(['Copy handle', 'Watch', 'Issue advisory', 'File report']);
        fireEvent.click(screen.getByTestId('subject-act-advisory'));
        const modal = screen.getByTestId('intel-advisory-modal');
        expect(within(modal).getByRole('heading', { name: 'Issue an advisory' })).toBeInTheDocument();
        fireEvent.change(within(modal).getByTestId('intel-advisory-instruction'), { target: { value: 'Do not engage single-ship.' } });
        fireEvent.change(within(modal).getByTestId('intel-advisory-reason'), { target: { value: 'Four reports at the L1 marker.' } });
        const before = fileReads();
        await act(async () => { fireEvent.click(within(modal).getByTestId('intel-advisory-submit')); });
        await settle();
        expect(h.act).toHaveBeenCalledWith('intel:issue_advisory', expect.objectContaining({ subjectId: SUBJ, severity: 'caution', instruction: 'Do not engage single-ship.' }));
        expect(screen.queryByTestId('intel-advisory-modal')).toBeNull();
        expect(fileReads()).toBeGreaterThan(before);
    });

    it('for a reader who cannot file it is the bar\'s primary, as the shell has it', async () => {
        h.perms = new Set(['intel:view', 'warrant:create']);
        renderFile({ canIssueAdvisory: true });
        await settle();
        expect(screen.getByTestId('subject-act-advisory')).toHaveClass('text-on-brand');
        expect(screen.getByTestId('subject-act-advisory')).not.toHaveClass('bg-ghost');
    });
});

describe('the advisories on the assessment, managed in place', () => {
    const ours = advisory({ id: 'ad-ours', reviewDueAt: iso(-2 * DAY) });
    const old = advisory({ id: 'ad-closed', open: false, closedAt: iso(DAY), closedReason: 'Left the system.', instruction: 'Hail first.' });

    it('a warrant:manage holder has Amend, Rescind and Keep on an advisory in force; a reader without it has Notes alone', async () => {
        h.answers.intel_subject = { intelSubject: file({ advisories: [ours] }) };
        const { unmount } = renderFile();
        await settle();
        const section = screen.getByTestId('subject-advisories');
        expect(within(section).getByRole('heading', { name: 'Advisories in force' })).toBeInTheDocument();
        expect(rowOf('ad-ours')).toHaveTextContent('Do not engage single-ship.');
        expect(actsOf('ad-ours')).toEqual(['Notes']);
        unmount();
        h.perms = new Set(['intel:view', 'warrant:manage']);
        renderFile();
        await settle();
        expect(actsOf('ad-ours')).toEqual(['Keep', 'Amend', 'Rescind', 'Notes', 'Delete']);
        // On the file the subject's own chip is not drawn again on its row.
        expect(within(rowOf('ad-ours')).queryByTestId('subject-chip')).toBeNull();
    });

    it('Rescind sends the page\'s own act with a reason, then reads the file again; Amend opens the same form', async () => {
        h.perms = new Set(['intel:view', 'warrant:manage']);
        h.answers.intel_subject = { intelSubject: file({ advisories: [ours] }) };
        renderFile();
        await settle();
        fireEvent.click(within(rowOf('ad-ours')).getByRole('button', { name: 'Amend' }));
        expect(within(screen.getByTestId('intel-advisory-modal')).getByRole('heading', { name: 'Amend the advisory on DeadeyeDrayton' })).toBeInTheDocument();
        fireEvent.click(within(screen.getByTestId('intel-advisory-modal')).getByRole('button', { name: 'Cancel' }));
        await settle();
        fireEvent.click(within(rowOf('ad-ours')).getByRole('button', { name: 'Rescind' }));
        const form = screen.getByTestId('intel-advisory-rescind');
        fireEvent.change(within(form).getByRole('textbox'), { target: { value: 'Left the system.' } });
        const before = fileReads();
        await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Rescind it' })); });
        await settle();
        expect(h.act).toHaveBeenCalledWith('intel:rescind_advisory', { advisoryId: 'ad-ours', reason: 'Left the system.' });
        expect(fileReads()).toBeGreaterThan(before);
    });

    it('in force strongest first; the rescinded on request; none in force said in words, never the Banner twice', async () => {
        const notice = advisory({ id: 'ad-notice', severity: 'notice', createdAt: iso(DAY) });
        const extreme = advisory({ id: 'ad-extreme', severity: 'extreme', createdAt: iso(9 * DAY) });
        expect(inForceAdvisories([notice, old, extreme]).map((a) => a.id)).toEqual(['ad-extreme', 'ad-notice']);
        expect(inForceAdvisories([notice, old, extreme])[0]).toBe(leadAdvisory([notice, old, extreme]));
        h.answers.intel_subject = { intelSubject: file({ advisories: [notice, old, extreme] }) };
        const { unmount } = renderFile();
        await settle();
        expect([...screen.getByTestId('subject-advisories-open').querySelectorAll('[data-advisory]')].map((e) => e.getAttribute('data-advisory'))).toEqual(['ad-extreme', 'ad-notice']);
        expect(rowOf('ad-closed')).toBeNull();
        // The lead advisory's banner heads the other tabs; on the assessment the list holds it.
        expect(screen.queryByTestId('subject-advisory')).toBeNull();
        fireEvent.click(screen.getByTestId('subject-advisories-closed-toggle'));
        expect(rowOf('ad-closed')).toHaveTextContent('Hail first.');
        unmount();
        renderFile({ tab: 'record' });
        await settle();
        expect(screen.getByTestId('subject-advisory')).toHaveTextContent('Extreme');
        expect(screen.queryByTestId('subject-advisories')).toBeNull();
        cleanup();
        h.answers.intel_subject = { intelSubject: file({ advisories: [old] }) };
        renderFile();
        await settle();
        expect(screen.getByTestId('subject-advisories-none')).toHaveTextContent('No advisory you can read is in force on this subject.');
    });
});

describe('an advisory about the reader is someone else\'s to change (lib/ownRecord.ts)', () => {
    const drawn = async (perms: string[], handle: string | null, over: Partial<IntelAdvisoryRow> = {}) => {
        h.perms = new Set(['intel:view', 'warrant:manage', ...perms]);
        h.handle = handle;
        h.answers.intel_subject = { intelSubject: file({ advisories: [advisory({ reviewDueAt: iso(DAY), ...over })] }) };
        const { unmount } = renderFile();
        await settle();
        const acts = actsOf('ad1');
        unmount();
        return acts.filter((a) => ['Keep', 'Amend', 'Rescind', 'Delete', 'Notes'].includes(String(a)));
    };
    it('no Amend, Rescind or Delete on it; Keep and Notes stay; an admin, another reader and an org with the same letters keep all', async () => {
        const all = ['Keep', 'Amend', 'Rescind', 'Notes', 'Delete'];
        expect(await drawn([], ' deadeyedrayton ')).toEqual(['Keep', 'Notes']);
        expect(await drawn(['admin:config:roles'], 'DeadeyeDrayton')).toEqual(all);
        expect(await drawn([], 'Somebody')).toEqual(all);
        expect(await drawn([], null)).toEqual(all);
        expect(await drawn([], 'DeadeyeDrayton', { subject: { id: SUBJ, kind: 'org', handle: 'DeadeyeDrayton' } })).toEqual(all);
    });

    it('nor is it offered to the bulk delete on The record', async () => {
        h.perms = new Set(['intel:view', 'warrant:manage', 'intel:manage']);
        h.answers.intel_subject = { intelSubject: file({ advisories: [advisory()] }) };
        const pick = async (handle: string) => {
            h.handle = handle;
            const { unmount } = renderFile({ tab: 'record', canManage: true, canDeleteAdvisories: true });
            await settle();
            const shown = document.querySelector('[data-advisory-pick="ad1"]') !== null;
            unmount();
            return shown;
        };
        expect(await pick('Somebody')).toBe(true);
        expect(await pick('DeadeyeDrayton')).toBe(false);
    });
});
