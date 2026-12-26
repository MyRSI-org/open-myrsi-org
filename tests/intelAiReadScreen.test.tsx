import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup, within } from '@testing-library/react';

// The subject file's AI summary is a tab of its own after the file; shown to intel:manage (Generate's gate) and to a reader
// the server handed a read, and to nobody else (hidden, never greyed; an address naming it for anyone else lands on the
// assessment, replaced). Generate sends intel:generate_summary with the subject id only and reads the file again; its run
// is said on the tab: running, refused in the server's words with Try again, or not set up.

const h = vi.hoisted(() => ({
    answers: {} as Record<string, unknown>,
    calls: [] as string[],
    rpc: vi.fn(),
    act: vi.fn(),
    addToast: vi.fn(),
    confirm: vi.fn(),
    perms: new Set<string>(),
    reader: { id: 7, level: 3, held: [] as number[], bypass: false, board: false },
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
vi.mock('../components/views/intel/intelClient', () => ({
    readIntel: async (q: string) => {
        const a = h.answers[q.split('&')[0]];
        if (a === undefined) throw new Error(`no read for ${q}`);
        return a;
    },
    intelAct: (action: string, payload: Record<string, unknown>) => h.act(action, payload),
    statusOf: () => null,
    wordsOf: (e: unknown, f: string) => (e instanceof Error && e.message ? e.message : f),
    useIntelRefresh: () => undefined,
    useIntelReader: () => ({ reader: h.reader, ladder: [{ level: 0, name: 'Unrestricted' }], markers: [], can: (p: string) => h.perms.has(p) }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [{ level: 0, name: 'Unrestricted' }] }) }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((iso?: string | null) => String(iso ?? ''), { date: (iso?: string | null) => `D:${String(iso ?? '').slice(0, 10)}`, time: () => '02:41', prefs: {} });
    return { useFormatDate: () => fmt, useAuth: () => ({ hasPermission: (p: string) => h.perms.has(p) }) };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ person }: { person?: { name: string } }) => <span data-member-chip="">{person?.name}</span>,
    MemberAvatar: () => null,
}));
vi.mock('../components/shared/ui/surface/SubjectChip', () => ({ default: ({ subject }: { subject: { handle: string } }) => <span>{subject.handle}</span> }));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: { intel: { enabled: true } } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openIntel: vi.fn() }) }));

import SubjectFile from '../components/views/intel/SubjectFile';
import type { IntelSubjectFile } from '../lib/intelReads';
import type { SubjectTab } from '../components/views/intel/intelScreensModel';

const SUBJ = '3f2a1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
const meta = { cap: 50, returned: 0, saturated: false, oldestIncludedAt: null };
const file = (aiRead: IntelSubjectFile['aiRead'] = null): IntelSubjectFile => ({
    subject: { id: SUBJ, kind: 'person', handle: 'DeadeyeDrayton', createdAt: iso(70 * 86_400_000) },
    assessment: { state: 'not_checked' } as unknown as IntelSubjectFile['assessment'], overrideBy: null, records: 1, above: 0,
    withheld: [], withheldMeta: meta, advisories: [], advisoriesMeta: meta, bulletins: [], bulletinsMeta: meta, tasks: [], tasksMeta: meta, watching: false, changes: [], aiRead, citedBy: null,
});
const READ = { summary: 'Waits past a quantum marker.', model: 'gemini-2.5-flash', generatedAt: '2026-10-11T02:44:00.000Z' };

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const onTab = vi.fn();
const onTabReplace = vi.fn();
const renderFile = (canManage: boolean, tab: SubjectTab = 'ai') => render(
    <SubjectFile id={SUBJ} tab={tab} onTab={onTab} onTabReplace={onTabReplace} onIndex={() => undefined} onTag={() => undefined} canWatch={false} canManage={canManage} />,
);
const subjectReads = () => h.calls.filter((q) => q.startsWith('intel_subject&')).length;
const tabNames = () => screen.getAllByRole('tab').map((t) => t.textContent?.replace(/\s*\d+$/, ''));
const card = () => document.querySelector('[data-ai-read]') as HTMLElement | null;

beforeEach(() => {
    h.answers = {
        intel_subject: { intelSubject: file() },
        intel_subject_records: { intelSubjectRecords: [], intelSubjectRecordsNext: null },
    };
    h.calls = [];
    h.perms = new Set();
    for (const f of [h.rpc, h.act, h.addToast, h.confirm, onTab, onTabReplace]) f.mockReset();
});
afterEach(cleanup);

describe('the AI summary tab: who has it', () => {
    it('no read and no intel:manage: no tab, no card, and an address naming the tab lands on the assessment, replaced', async () => {
        renderFile(false, 'ai');
        await settle();
        expect(tabNames()).toEqual(['The assessment', 'The record', 'Associates']);
        expect(card()).toBeNull();
        expect(screen.queryByRole('button', { name: /generate/i })).toBeNull();
        expect(screen.getByRole('tab', { name: 'The assessment' })).toHaveAttribute('aria-selected', 'true');
        expect(onTabReplace).toHaveBeenCalledWith('assessment');
        expect(onTab).not.toHaveBeenCalled();
    });

    it('a read to a reader without intel:manage: the tab, the read with its model and time, and no Regenerate', async () => {
        h.answers.intel_subject = { intelSubject: file(READ) };
        renderFile(false, 'ai');
        await settle();
        expect(tabNames()).toEqual(['The assessment', 'The record', 'Associates', 'AI summary']);
        expect(screen.getByRole('tab', { name: 'AI summary' })).toHaveAttribute('aria-selected', 'true');
        expect(screen.getByText('Waits past a quantum marker.')).toBeTruthy();
        expect(card()?.textContent).toContain('gemini-2.5-flash');
        expect(card()).toHaveAttribute('data-ai-state', 'read');
        expect(screen.queryByRole('button', { name: /generate/i })).toBeNull();
        expect(onTabReplace).not.toHaveBeenCalled();
    });

    it('the summary is no longer at the foot of the assessment: it is the tab\'s alone', async () => {
        h.answers.intel_subject = { intelSubject: file(READ) };
        renderFile(true, 'assessment');
        await settle();
        expect(screen.getByRole('tab', { name: 'AI summary' })).toHaveAttribute('aria-selected', 'false');
        expect(card()).toBeNull();
        expect(screen.queryByText('Waits past a quantum marker.')).toBeNull();
    });

    it('a click on the tab is a history step (onTab); an arrow key onto it is a replace (onTabReplace)', async () => {
        renderFile(true, 'record');
        await settle();
        fireEvent.click(screen.getByRole('tab', { name: 'AI summary' }));
        expect(onTab).toHaveBeenCalledWith('ai');
        expect(onTabReplace).not.toHaveBeenCalled();
        fireEvent.keyDown(screen.getByRole('tab', { name: 'Associates' }), { key: 'ArrowRight' });
        expect(onTabReplace).toHaveBeenCalledWith('ai');
    });
});

describe('the AI summary tab: its states', () => {
    it('intel:manage with no read: says so, and Generate sends the subject id alone, runs, then the file is read again', async () => {
        renderFile(true);
        await settle();
        expect(card()).toHaveAttribute('data-ai-state', 'empty');
        expect(within(card() as HTMLElement).getByText('No summary you can read yet.')).toBeTruthy();
        const before = subjectReads();
        let finish: (v: unknown) => void = () => undefined;
        h.rpc.mockImplementation(() => new Promise((r) => { finish = r; }));
        fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('intel:generate_summary', { subjectId: SUBJ });
        expect(card()).toHaveAttribute('data-ai-state', 'running');
        expect(within(card() as HTMLElement).getByRole('status', { name: 'Writing the summary' })).toBeTruthy();
        await act(async () => { finish({ generatedAt: READ.generatedAt, model: READ.model }); });
        await settle();
        expect(subjectReads()).toBeGreaterThan(before);
        expect(h.addToast).toHaveBeenCalledWith('AI summary generated', expect.anything(), '', { variant: 'success' });
        expect(card()).not.toHaveAttribute('data-ai-state', 'running');
    });

    it('intel:manage over a read: Regenerate', async () => {
        h.answers.intel_subject = { intelSubject: file(READ) };
        renderFile(true);
        await settle();
        expect(screen.getByRole('button', { name: 'Regenerate' })).toBeTruthy();
    });

    it('a refusal is said on the tab in the server\'s words, with Try again that asks again', async () => {
        renderFile(true);
        await settle();
        h.rpc.mockRejectedValue(Object.assign(new Error('The AI is busy right now. Try again in a few minutes.'), { code: 'AI_BUSY' }));
        fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
        await settle();
        expect(card()).toHaveAttribute('data-ai-state', 'failed');
        const failed = screen.getByTestId('ai-read-failed');
        expect(failed).toHaveTextContent('The AI is busy right now. Try again in a few minutes.');
        fireEvent.click(within(failed).getByRole('button', { name: 'Try again' }));
        await settle();
        expect(h.rpc).toHaveBeenCalledTimes(2);
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('an AI that is not set up is said in the server\'s words, with no Try again beside them', async () => {
        renderFile(true);
        await settle();
        h.rpc.mockRejectedValue(Object.assign(new Error('AI is turned off for this organisation.'), { code: 'AI_OFF' }));
        fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
        await settle();
        expect(card()).toHaveAttribute('data-ai-state', 'not-set-up');
        const said = screen.getByTestId('ai-read-not-set-up');
        expect(said).toHaveTextContent('AI is turned off for this organisation.');
        expect(within(said).queryByRole('button')).toBeNull();
        expect(screen.queryByTestId('ai-read-failed')).toBeNull();
    });
});
