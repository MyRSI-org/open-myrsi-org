import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup, waitFor } from '@testing-library/react';

// =============================================================================
// The owner's review queue error. The queue read answered 200 and the page drew the waiting report; 200 ms later
// "Accepting this will" asked the server's preview, and when it landed the page broke and the owner reloaded. The cause:
// `intelAct` handed back the dispatcher's whole answer (`{ success: true, data }`, api/services.ts) as the handler's
// result, so the preview drawn was the envelope and `preview.before.word` threw. Every Intelligence act's result was the
// envelope: accept's subject (Accept and raise), Seen now's record (its Undo), a raised bulletin's id.
//
// The officer's own filing, level 5, no caveats, a catalogue place, a person subject, and the preview of a subject with
// nothing accepted yet ("unknown", unconfirmed to single source). Ids synthetic.
// =============================================================================

const h = vi.hoisted(() => ({ posts: [] as Array<{ action: string; payload: Record<string, unknown> }>, preview: null as unknown }));

const REPORT = '4ec04d00-0000-4000-8000-000000000301';
const SUBJECT = '5ab1ec70-0000-4000-8000-000000000302';
const ME = 101;

const QUEUE = {
    intelQueue: [{
        id: REPORT, subjectId: SUBJECT, kind: 'report', origin: 'local', state: 'unverified', sureness: 'first_hand', level: 5, markers: [],
        summary: 'This is a test.', tags: [], evidenceUrls: [], place: { key: 1028, name: 'Jumptown', path: 'Stanton > Crusader > Daymar > Jumptown', text: null },
        occurredAt: null, createdAt: '2026-11-16T10:39:08.186241+00:00', filer: { id: ME, name: 'kestrel', avatarUrl: null }, sourceLabel: null, own: true,
        acceptedAt: null, acceptedBy: null, acceptedByFiler: false, rejectedAt: null, rejectedReason: null, withdrawnAt: null, weightless: false,
        carriedThreat: null, affiliatedOrg: null, taskId: null, requestId: null, bulletinId: null, endsAt: null,
    }],
    intelQueueMeta: { cap: 50, returned: 1, saturated: false, oldestIncludedAt: null },
    intelQueueNext: null,
    intelQueueSubjects: [{ id: SUBJECT, kind: 'person', handle: 'Subject0' }],
};
const PREVIEW = {
    before: { word: 'unknown', confidence: 'unconfirmed', pattern: false },
    after: { word: 'unknown', confidence: 'single_source', pattern: false },
    patternTripped: false, acceptedByFiler: true,
};

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({
        currentUser: { id: 101, clearanceLevel: { level: 5 }, limitingMarkers: [{ id: 3 }], permissions: ['intel:view', 'intel:create', 'intel:verify', 'intel:manage', 'request:dispatch'] },
        hasPermission: () => true,
    }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        securityClearances: [
            { id: 1, level: 0, name: 'Unclassified' }, { id: 2, level: 1, name: 'Official' }, { id: 3, level: 2, name: 'Official Sensitive' },
            { id: 4, level: 3, name: 'Protected' }, { id: 5, level: 4, name: 'Secret' }, { id: 6, level: 5, name: 'Top Secret' },
        ],
        limitingMarkers: [{ id: 3, name: 'No Foreign Nationals', code: 'NOFORN', syncRestricted: true }],
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../components/shared/ui/surface/SubjectChip', () => ({ default: ({ subject }: { subject: { handle: string } }) => <span data-testid="subject-chip">{subject.handle}</span> }));

import ReviewQueuePage from '../components/views/intel/queue/ReviewQueuePage';
import { intelAct } from '../components/views/intel/intelClient';

/** A crash in the page is caught here and said, so the suite reads it rather than dying on it. */
class Caught extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
    state = { error: null as Error | null };
    static getDerivedStateFromError(error: Error) { return { error }; }
    componentDidCatch() { /* said below */ }
    render() { return this.state.error ? <p data-testid="crashed">{this.state.error.message}</p> : this.props.children; }
}

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
    h.posts = [];
    h.preview = PREVIEW;
    vi.stubGlobal('fetch', vi.fn(async (url: unknown, init?: { method?: string; body?: string }) => {
        const u = String(url);
        if (init?.method === 'POST' && u === '/api/services') {
            const { action, payload } = JSON.parse(init.body ?? '{}') as { action: string; payload: Record<string, unknown> };
            h.posts.push({ action, payload });
            // The dispatcher's answer to every authenticated act (api/services.ts): the handler's result is `data`.
            if (action === 'intel:preview_accept') return json({ success: true, data: h.preview });
            if (action === 'intel:accept_report') return json({ success: true, data: { id: REPORT, subjectId: SUBJECT, acceptedByFiler: true } });
            return json({ success: true });
        }
        if (u.endsWith('subset=intel_queue_count')) return json({ intelQueueCount: 1 });
        if (u.endsWith('subset=intel_queue')) return json(QUEUE);
        throw new Error(`unexpected fetch ${u}`);
    }));
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

const mount = async (onRaise = vi.fn()) => {
    render(<Caught><ReviewQueuePage onRaiseBulletin={onRaise} /></Caught>);
    await waitFor(() => expect(screen.getByTestId('intel-queue-item')).toBeInTheDocument());
    return onRaise;
};

describe('the review queue on \'s answer (the real client path)', () => {
    it('an act answers its handler\'s result, never the dispatcher\'s envelope; nothing when the handler returned nothing', async () => {
        await expect(intelAct('intel:preview_accept', { reportId: REPORT })).resolves.toEqual(PREVIEW);
        await expect(intelAct('intel:ask_report', { reportId: REPORT, question: 'Where?' })).resolves.toBeUndefined();
    });

    it('draws the waiting report and what accepting will do, and does not break when the preview lands', async () => {
        await mount();
        expect(screen.getByTestId('intel-queue-summary')).toHaveTextContent('This is a test.');
        await waitFor(() => expect(h.posts.some((p) => p.action === 'intel:preview_accept')).toBe(true));
        expect(h.posts.find((p) => p.action === 'intel:preview_accept')?.payload).toEqual({ reportId: REPORT, level: 5, markerIds: [] });
        expect(await screen.findByText('You filed this one: the record will say it was accepted by its filer.', {}, { timeout: 2000 })).toBeInTheDocument();
        expect(screen.getByTestId('intel-queue-will')).toHaveTextContent('Threat assessment stays Unknown');
        expect(screen.getByTestId('intel-queue-will')).toHaveTextContent('Confidence, Unconfirmed to Single source');
        expect(screen.queryByTestId('crashed')).toBeNull();
        expect(screen.queryByTestId('intel-queue-unavailable')).toBeNull();
    });

    it('a preview answer that is not one is said as not worked out, never drawn and never a broken page', async () => {
        h.preview = { word: 'unknown' };
        await mount();
        expect(await screen.findByText("Couldn't work out what accepting will do. You can still decide.", {}, { timeout: 2000 })).toBeInTheDocument();
        expect(screen.queryByTestId('crashed')).toBeNull();
        expect(screen.getByTestId('intel-queue-accept')).toBeInTheDocument();
    });

    it('Accept and raise opens the bulletin on the subject the server accepted the report to', async () => {
        const onRaise = await mount();
        await screen.findByText('You filed this one: the record will say it was accepted by its filer.', {}, { timeout: 2000 });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Accept and raise a bulletin' })); });
        await waitFor(() => expect(onRaise).toHaveBeenCalled());
        expect(onRaise).toHaveBeenCalledWith({ id: SUBJECT, kind: 'person', handle: 'Subject0' }, { level: 5, markerIds: [] });
        expect(h.posts.find((p) => p.action === 'intel:accept_report')?.payload).toEqual({ reportId: REPORT, fromSubjectId: SUBJECT, level: 5, markerIds: [] });
    });
});
