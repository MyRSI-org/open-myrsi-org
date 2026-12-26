import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// Onboarding
// =============================================================================
// Probation is the end of joining: the focal card (the Dial of days, what they have done read back with no rating, the
// org's checklist, the sponsor), the three verdicts each with a reason, Extend offered once, Part ways stating the
// departure's consequences FIRST (or, for someone who may not record departures, that the departure waits), rows for
// the other tracks ("Day 8 · no sponsor assigned"), and accepted-not-started rows with Start onboarding. Every act is
// hr:manager's and hidden without it; nobody acts on their own track; the sponsor may tick their member's checklist.

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 9, 18, 12);
const iso = (ms: number) => new Date(ms).toISOString();
const h = vi.hoisted(() => ({
    permissions: new Set<string>(),
    selfId: 5,
    act: vi.fn(async (_action: string, _payload: Record<string, unknown>): Promise<unknown> => ({})),
    addToast: vi.fn(),
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: h.selfId, name: 'Viewer', roleId: 2 }, hasPermission: (p: string) => h.permissions.has(p) }),
    useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { clientRoleId: 1 } }) }));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        allUsers: [
            { id: 5, name: 'Viewer', roleId: 2 }, { id: 7, name: 'Kova Sen', roleId: 2 }, { id: 21, name: 'Dax Ferro', roleId: 2 },
            { id: 22, name: 'Marek Vald', roleId: 2 }, { id: 23, name: 'Nils Aberg', roleId: 2 }, { id: 30, name: 'A Client', roleId: 1 },
        ],
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../hooks/usePersonnelRecord', () => ({
    usePersonnelRecord: () => ({
        status: 'ready',
        retry: () => undefined,
        record: { counts: { operations: { state: 'ok', data: 11 }, requests: { state: 'ok', data: 6 }, certifications: 2, commendations: 0 }, conduct: [] },
    }),
}));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ MemberAvatar: () => <span />, default: ({ userId }: { userId?: number }) => <span data-chip={userId}>{`member ${userId}`}</span> }));
vi.mock('../components/views/peopleOps/peopleOpsClient', async (orig) => ({
    ...(await orig<typeof import('../components/views/peopleOps/peopleOpsClient')>()),
    peopleOpsAct: h.act,
}));

const OnboardingPage = (await import('../components/views/peopleOps/onboarding/OnboardingPage')).default;
const model = await import('../components/views/peopleOps/onboarding/onboardingModel');
const { DEPARTURE_CONSEQUENCES, DEPARTURE_OWED_LINE } = await import('../lib/departureWords');
type Read = import('../components/views/peopleOps/onboarding/onboardingModel').OnboardingRead;

const CHECKLIST = [{ id: 'i1', label: 'RSI handle verified', position: 0 }, { id: 'i2', label: 'Comms check with sponsor', position: 1 }];
const DUE = { id: 't-due', userId: 21, caseId: null, acceptedAt: iso(NOW - 31 * DAY), startedAt: iso(NOW - 29 * DAY), endsAt: iso(NOW + DAY - 3_600_000), sponsorUserId: 7, extendedAt: null, extensionReason: null, tickedItemIds: ['i1'] };
const NO_SPONSOR = { id: 't-new', userId: 22, caseId: null, acceptedAt: iso(NOW - 8 * DAY), startedAt: iso(NOW - 7 * DAY), endsAt: iso(NOW + 23 * DAY), sponsorUserId: null, extendedAt: null, extensionReason: null, tickedItemIds: [] };
const WAITING = { id: 't-wait', userId: 23, caseId: null, acceptedAt: iso(NOW - 2 * DAY), startedAt: null, endsAt: null, sponsorUserId: null, extendedAt: null, extensionReason: null, tickedItemIds: [] };

const readOf = (tracks: Read['tracks']): Read => ({ tracks, meta: null, next: null, checklist: CHECKLIST });
const show = async (tracks: Read['tracks'] = [WAITING, NO_SPONSOR, DUE]) => {
    const load = vi.fn(async () => readOf(tracks));
    render(<OnboardingPage load={load} now={NOW} />);
    await screen.findByTestId('onboarding-page');
    return load;
};

beforeEach(() => {
    h.permissions = new Set(['hr:recruiter', 'hr:manager']);
    h.selfId = 5;
    h.act.mockClear();
    h.addToast.mockClear();
});
afterEach(() => cleanup());

describe('the focal card', () => {
    it('is the most pressing started track: the Dial of days, what they have done read back, never a rating', async () => {
        await show();
        const focal = screen.getByTestId('onboarding-focal');
        expect(focal).toHaveAttribute('data-track', 't-due');
        expect(within(focal).getByRole('img', { name: 'Day 30 of 30' })).toHaveAttribute('data-fill', 'once');
        expect(within(focal).getByTestId('onboarding-review')).toHaveTextContent('Review due today');
        const acts = within(focal).getByTestId('onboarding-acts');
        expect(acts.textContent).toContain('Ops flown');
        expect(acts.textContent).toContain('11');
        expect(document.body.textContent).not.toMatch(/rating/i);
        expect(within(focal).getByText('Kova Sen')).toBeInTheDocument();
        expect(within(focal).getByText(/1 of 2/)).toBeInTheDocument();
    });

    it('Extend is offered once: never on a track already extended', async () => {
        await show();
        expect(within(screen.getByTestId('onboarding-verdicts')).getByRole('button', { name: 'Extend once' })).toBeInTheDocument();
        cleanup();
        await show([{ ...DUE, extendedAt: iso(NOW - DAY), extensionReason: 'More time on comms.' }]);
        const verdicts = screen.getByTestId('onboarding-verdicts');
        expect(within(verdicts).queryByRole('button', { name: 'Extend once' })).toBeNull();
        expect(within(verdicts).getByRole('button', { name: 'Confirm as full member' })).toBeInTheDocument();
        expect(within(verdicts).getByRole('button', { name: 'Part ways' })).toBeInTheDocument();
        expect(model.extendOffered({ startedAt: DUE.startedAt, extendedAt: null })).toBe(true);
        expect(model.extendOffered({ startedAt: DUE.startedAt, extendedAt: iso(NOW) })).toBe(false);
    });

    it('Part ways states the departure\'s consequences first, takes a reason, and records the verdict', async () => {
        h.permissions.add('personnel:record_departure');
        await show();
        fireEvent.click(within(screen.getByTestId('onboarding-verdicts')).getByRole('button', { name: 'Part ways' }));
        const consequences = await screen.findByTestId('part-ways-consequences');
        expect(Array.from(consequences.querySelectorAll('li')).map((li) => li.textContent)).toEqual([...DEPARTURE_CONSEQUENCES]);
        const reason = screen.getByTestId('onboarding-verdict-reason');
        // Consequences before the reason and the one confirm, in reading order.
        expect(consequences.compareDocumentPosition(reason) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        const submit = screen.getByTestId('onboarding-verdict-submit');
        expect(submit).toBeDisabled();
        fireEvent.change(reason, { target: { value: 'Missed every op.' } });
        fireEvent.click(submit);
        await waitFor(() => expect(h.act).toHaveBeenCalledWith('hr:probation_verdict', { trackId: 't-due', verdict: 'part_ways', reason: 'Missed every op.' }));
    });

    it('Part ways by someone who may not record departures says the departure waits, not that their access ends now', async () => {
        await show();
        fireEvent.click(within(screen.getByTestId('onboarding-verdicts')).getByRole('button', { name: 'Part ways' }));
        const consequences = await screen.findByTestId('part-ways-consequences');
        expect(consequences.textContent).toBe(DEPARTURE_OWED_LINE);
        expect(consequences.textContent).not.toContain(DEPARTURE_CONSEQUENCES[0]);
    });

    it('Part ways says what the server did, read off the reply\'s data: a departure owed is never told as one recorded', async () => {
        // The real reply: the dispatcher's envelope round the handler's { trackId, verdict, departure } (api/services.ts).
        h.act.mockImplementationOnce(async () => ({ success: true, data: { trackId: 't-due', verdict: 'part_ways', departure: 'owed' } }));
        await show();
        fireEvent.click(within(screen.getByTestId('onboarding-verdicts')).getByRole('button', { name: 'Part ways' }));
        fireEvent.change(await screen.findByTestId('onboarding-verdict-reason'), { target: { value: 'Missed every op.' } });
        fireEvent.click(screen.getByTestId('onboarding-verdict-submit'));
        await waitFor(() => expect(h.addToast).toHaveBeenCalledWith('Verdict recorded. Their departure is owed to someone who may record it.', null, '', { variant: 'success' }));
        expect(h.addToast.mock.calls.map((c) => c[0])).not.toContain('They have left the org. Their record stays.');
    });

    it('every act is hr:manager\'s: a recruiter sees the card, the rows and the checklist, and no verdict, sponsor, start or tick', async () => {
        h.permissions = new Set(['hr:recruiter']);
        await show();
        expect(screen.getByTestId('onboarding-focal')).toBeInTheDocument();
        expect(screen.queryByTestId('onboarding-verdicts')).toBeNull();
        expect(screen.queryByRole('button', { name: /Assign sponsor|Change sponsor|Start onboarding/ })).toBeNull();
        expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
        expect(screen.getByText('RSI handle verified')).toBeInTheDocument();
    });

    it('nobody acts on their own track', async () => {
        h.selfId = 21;
        await show([DUE]);
        expect(screen.queryByTestId('onboarding-verdicts')).toBeNull();
        expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    });

    it('the track\'s sponsor may tick their member\'s checklist without the manager rung', async () => {
        h.permissions = new Set(['hr:recruiter']);
        h.selfId = 7;
        await show([DUE]);
        const item = screen.getByRole('checkbox', { name: 'Comms check with sponsor' });
        expect(item).toHaveAttribute('aria-checked', 'false');
        fireEvent.click(item);
        await waitFor(() => expect(h.act).toHaveBeenCalledWith('hr:tick_checklist', { trackId: 't-due', itemId: 'i2', ticked: true }));
        expect(screen.queryByTestId('onboarding-verdicts')).toBeNull();
    });
});

describe('the rows', () => {
    it('a started track reads "Day 8 · no sponsor assigned · checklist 0 of 2" with Assign sponsor', async () => {
        await show();
        const row = document.querySelector('[data-onboarding-row="t-new"]') as HTMLElement;
        expect(row.textContent).toContain('Day 8 · no sponsor assigned · checklist 0 of 2');
        fireEvent.click(within(row).getByRole('button', { name: 'Assign sponsor' }));
        const pick = await screen.findByTestId('onboarding-sponsor-pick');
        // A Client and the member themselves are never offered.
        const offered = Array.from(pick.querySelectorAll<HTMLInputElement>('input[type="radio"]')).map((o) => o.value);
        expect(offered).toContain('7');
        expect(offered).not.toContain('30');
        expect(offered).not.toContain('22');
        fireEvent.click(pick.querySelector('input[type="radio"][value="7"]') as HTMLInputElement);
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Assign sponsor' }));
        await waitFor(() => expect(h.act).toHaveBeenCalledWith('hr:assign_sponsor', { trackId: 't-new', sponsorUserId: 7 }));
    });

    it('an accepted member who has not started is a row with Start onboarding', async () => {
        await show();
        const waiting = document.querySelector('[data-onboarding-waiting="t-wait"]') as HTMLElement;
        expect(waiting.textContent).toContain('not started');
        fireEvent.click(within(waiting).getByRole('button', { name: 'Start onboarding' }));
        await waitFor(() => expect(h.act).toHaveBeenCalledWith('hr:start_onboarding', { trackId: 't-wait' }));
    });

    it('a row chosen becomes the focal card', async () => {
        await show();
        fireEvent.click(screen.getByRole('button', { name: /Open .*onboarding/ }));
        expect(screen.getByTestId('onboarding-focal')).toHaveAttribute('data-track', 't-new');
    });
});

describe('honest reads', () => {
    it('a read that fails says so with Try again, never "Nobody is in onboarding."', async () => {
        const load = vi.fn(async () => { throw new Error('people_onboarding unreadable'); });
        render(<OnboardingPage load={load} now={NOW} />);
        expect(await screen.findByText("Couldn't read onboarding.")).toBeInTheDocument();
        expect(screen.queryByTestId('onboarding-empty')).toBeNull();
    });

    it('lands a track through an allowlist and refuses an answer that is not one; an archived item\'s tick never counts', () => {
        expect(() => model.landOnboarding({})).toThrow();
        const read = model.landOnboarding({ peopleOnboarding: [{ ...DUE, extra: 'x' }, { id: 1 }], peopleChecklist: CHECKLIST, peopleOnboardingNext: null });
        expect(read.tracks).toHaveLength(1);
        expect(Object.keys(read.tracks[0])).not.toContain('extra');
        expect(model.ticksOf({ tickedItemIds: ['i1', 'gone'] }, CHECKLIST)).toBe(1);
        expect(model.onboardingFacts([DUE, NO_SPONSOR, WAITING], true, NOW)).toEqual(['2+ in track', { text: '1+ due', tone: 'warn' }]);
    });
});

describe("the sponsor's word", () => {
    const WORD = { text: 'Took the medic seat on Hollow Tide without being asked. Ready.', at: '2026-10-13T09:00:00.000Z' };

    it('the reviewer reads it beside the verdicts, signed by the sponsor (their MemberChip) with its date', async () => {
        await show([{ ...DUE, sponsorWord: WORD }]);
        const word = within(screen.getByTestId('onboarding-focal')).getByTestId('sponsor-word');
        expect(word).toHaveTextContent(WORD.text);
        expect(word).toHaveTextContent('Signed by');
        expect(word.querySelector('[data-chip="7"]')).not.toBeNull();
        expect(word).toHaveTextContent('2026-10-13');
        expect(screen.getByTestId('onboarding-verdicts')).toBeInTheDocument();
        expect(screen.queryByTestId('sponsor-word-editor')).toBeNull();
    });

    it('a sponsor who wrote nothing is said; a track sent without the word draws no word at all', async () => {
        await show([{ ...DUE, sponsorWord: null }]);
        expect(screen.getByTestId('sponsor-word-none')).toHaveTextContent('No word from their sponsor yet.');
        cleanup();
        await show([DUE]);
        expect(screen.queryByTestId('sponsor-word')).toBeNull();
        expect(screen.queryByTestId('sponsor-word-editor')).toBeNull();
    });

    it('the sponsor on this page writes it: hr:write_sponsor_word for this track as they leave the field', async () => {
        h.selfId = 7;
        h.permissions = new Set(['hr:recruiter']);
        await show([{ ...DUE, sponsorWord: null }]);
        const box = within(screen.getByTestId('sponsor-word-editor')).getByRole('textbox');
        fireEvent.change(box, { target: { value: 'Ready.' } });
        fireEvent.blur(box);
        await waitFor(() => expect(h.act).toHaveBeenCalledWith('hr:write_sponsor_word', { trackId: 't-due', text: 'Ready.' }));
        expect(screen.queryByTestId('sponsor-word')).toBeNull();
    });

    it('a pause after a space: the word comes back as typed on the re-read, and the next word follows the space', async () => {
        h.selfId = 7;
        h.permissions = new Set(['hr:recruiter']);
        let current: Read['tracks'][number] = { ...DUE, sponsorWord: null };
        // The writer keeps the word as typed (lib/db/hrOnboarding.ts writeSponsorWord) and sends hr_update; the page re-reads on the relay.
        h.act.mockImplementation(async (_a: string, p: Record<string, unknown>) => {
            current = { ...DUE, sponsorWord: { text: String(p.text), at: iso(NOW) } };
            return { trackId: 't-due', written: true };
        });
        const load = vi.fn(async () => readOf([current]));
        const { rerender } = render(<OnboardingPage load={load} now={NOW} refreshSignal={0} />);
        await screen.findByTestId('onboarding-page');
        const box = within(screen.getByTestId('sponsor-word-editor')).getByRole('textbox') as HTMLTextAreaElement;
        fireEvent.change(box, { target: { value: 'Turns up early ' } });
        await waitFor(() => expect(h.act).toHaveBeenCalledWith('hr:write_sponsor_word', { trackId: 't-due', text: 'Turns up early ' }), { timeout: timeBudget(3000) });
        // The id-only hr_update relay bumps the page's refreshSignal.
        rerender(<OnboardingPage load={load} now={NOW} refreshSignal={1} />);
        await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
        await waitFor(() => expect(box.value).toBe('Turns up early '));
        fireEvent.change(box, { target: { value: `${box.value}and ready` } });
        expect(box.value).toBe('Turns up early and ready');
        h.act.mockReset();
        h.act.mockImplementation(async () => ({}));
    }, timeBudget(10_000));

    it('lands the word only when sent: absent stays absent, a malformed word is none', () => {
        const read = model.landOnboarding({ peopleOnboarding: [{ ...DUE, sponsorWord: WORD }, { ...DUE, id: 't-2' }, { ...DUE, id: 't-3', sponsorWord: { text: 5 } }], peopleChecklist: CHECKLIST });
        expect(read.tracks[0].sponsorWord).toEqual(WORD);
        expect(read.tracks[1]).not.toHaveProperty('sponsorWord');
        expect(read.tracks[2]).toHaveProperty('sponsorWord', null);
    });
});
