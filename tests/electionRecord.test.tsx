import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { ElectionType } from '../types';
import { formatOpDateTimeWithZone, getUserTimezoneLabel, toLocalDatetimeValue } from '../lib/time';
import type { GovElectionCandidate, GovElectionRecord, GovElectionProjection } from '../lib/governmentReads';
import { CERTIFY_BLOCKER_WORDS, GOV_PROJECTION_RATE_LIMITED } from '../lib/governmentReads';
import { INBOX_REFRESH_EVENT } from '../lib/inboxRefresh';
import { GOVERNMENT_UPDATE_EVENT } from '../lib/governmentRealtime';

// =============================================================================
// The election's record page: the console, the booth and the count, mounted
// =============================================================================
// ElectionRecordPage reads its own strict record (`gov_election`), so the seam here is apiService.getStateSubset (the
// read) beside the contexts (who is looking, the RPC recorder, the toasts, the confirm dialog). Every assertion drives
// the screen and reads what the member sees or what the server was sent. The schedule) are carried over from the v15
// body's suite onto the new page.

const h = vi.hoisted(() => ({
    user: { id: 5, name: 'Officer Ada' } as { id: number; name: string } | null,
    perms: [] as string[],
    record: null as unknown,
    reads: [] as string[],
    answer: null as null | ((subset: string) => Promise<unknown>),
    elections: [] as unknown[],
    positions: [] as unknown[],
    holders: [] as unknown[],
    rpc: [] as Array<{ action: string; payload: unknown }>,
    failing: new Map<string, string>(),
    gate: null as null | Promise<unknown>,
    confirms: [] as Array<{ title: string; message: string }>,
    toasts: [] as string[],
    refreshes: 0,
}));

vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((iso?: string | null) => (iso ? `T(${iso})` : '·'), {
        date: (iso?: string | null) => (iso ? `D(${iso})` : '·'),
        time: (iso?: string | null) => (iso ? `H(${iso})` : '·'),
        prefs: {},
    });
    return {
        useAuth: () => ({ currentUser: h.user, hasPermission: (p: string) => h.perms.includes(p) }),
        useFormatDate: () => fmt,
    };
});
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        allUsers: [],
        rpcAction: async (action: string, payload: unknown) => {
            h.rpc.push({ action, payload });
            if (h.gate) await h.gate;
            const refusal = h.failing.get(action);
            if (refusal) throw new Error(refusal);
            return null;
        },
    }),
}));
vi.mock('../contexts/GovernmentContext', () => ({
    useGovernment: () => ({
        governmentElections: h.elections,
        governmentPositions: h.positions,
        governmentPositionHolders: h.holders,
        refreshGovernment: async () => { h.refreshes += 1; },
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({
        addToast: (title: string) => { h.toasts.push(title); },
        confirm: async (o: { title: string; message: string }) => { h.confirms.push(o); return true; },
    }),
}));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            h.reads.push(subset);
            if (h.answer) return h.answer(subset);
            if (subset.startsWith('gov_election&')) return structuredClone(h.record);
            throw Object.assign(new Error('unexpected read'), { status: 500 });
        },
    },
}));

const { default: ElectionRecordPage } = await import('../components/views/government/elections/ElectionRecordPage');

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const inFuture = (ms: number) => new Date(Date.now() + ms).toISOString();
const localIn = (ms: number) => {
    const local = toLocalDatetimeValue(inFuture(ms));
    return { local, iso: new Date(local).toISOString() };
};
const ZONE = getUserTimezoneLabel();
const zoned = (iso: string) => formatOpDateTimeWithZone(iso, {});

const OFFICER = 'gov:electoral_officer';
const PARTICIPATE = 'gov:participate';
const SECRECY = "Nobody in the app can see how you voted. Whoever runs the database could still read it.";

type Rec = GovElectionRecord;
type ElectionOver = Partial<Rec['election']>;

const person = (id: number, name: string) => ({ id, name, avatarUrl: null });
const cand = (id: number, userId: number, name: string, over: Partial<GovElectionCandidate> = {}): GovElectionCandidate => ({
    id, person: person(userId, name), statement: null, declaredAt: inFuture(-5 * DAY), ...over,
});
const VALE = cand(11, 7, 'Cdr Vale', { statement: 'Same again, with receipts.' });
const OKONKWO = cand(12, 8, 'CPO Okonkwo');

function rec(over: ElectionOver = {}, rest: Partial<Omit<Rec, 'election'>> = {}): Rec {
    const status = over.status ?? 'Voting';
    const opened = ['Voting', 'Counting', 'Counted', 'Concluded', 'Void', 'Runoff'].includes(status);
    return {
        election: {
            id: 1, title: 'Speaker election', status, electionType: 'SimpleMajority', office: { id: 3, name: 'Speaker', abolished: false },
            isByElection: false, parentElectionId: null, candidacyStart: null, candidacyEnd: null, votingStart: null, votingEnd: null,
            countOutcome: null, flagReason: null, createdAt: inFuture(-10 * DAY), description: null, minCandidates: 2, maxWinners: 1,
            minVoterTurnoutPct: null, minVoteThresholdPct: null, allowRunoff: false, runoffTopN: 2, remainingTermDays: null,
            createdBy: person(1, 'Clerk Ro'), concludedAt: null, conclusionReason: null, certifiedAt: null, certifiedBy: null, countedAt: null,
            pollsClosedAt: null, votingOpenedAt: null, nominationsClosedAt: null, flaggedAt: null, candidacyOpenedAt: null,
            actors: { candidacyOpened: null, nominationsClosed: null, votingOpened: null, pollsClosed: null, ended: null },
            parent: null, runoff: null,
            ...over,
        },
        candidates: { state: 'ok', data: [VALE, OKONKWO] },
        turnout: opened ? { state: 'ok', data: { voters: 156, electorate: 412, electorateSource: 'snapshot', percent: 37.9, quorumPct: null, reached: null } } : null,
        me: { hasVoted: false, sealed: false, mayProject: false },
        ...(status === 'Counted' ? { certifyBlocker: { state: 'ok' as const, data: null } } : {}),
        ...rest,
    };
}

const counted = (over: ElectionOver = {}, cands: GovElectionCandidate[] = [{ ...VALE, votes: 30, percent: 71.4, isWinner: true }, { ...OKONKWO, votes: 12, percent: 28.6, isWinner: false }]) =>
    rec({ status: 'Counted', countOutcome: 'elected', countedAt: inFuture(-HOUR), pollsClosedAt: inFuture(-2 * HOUR), ...over }, { candidates: { state: 'ok', data: cands } });

const onGone = vi.fn();
const onOpenElection = vi.fn();
async function page(r: Rec | null) {
    h.record = r;
    const out = render(<ElectionRecordPage electionId={1} icon="fa-landmark" crumbs={[{ label: 'Government' }, { label: 'Elections' }]} onGone={onGone} onOpenElection={onOpenElection} bodyClassName="" />);
    if (r) await screen.findByTestId('election-console');
    return out;
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const noButton = (name: string | RegExp) => expect(screen.queryByRole('button', { name })).toBeNull();
const dialog = () => screen.getByRole('dialog');
const submitDialog = () => {
    const form = dialog().querySelector('form');
    if (!form) throw new Error('the dialog has no form');
    fireEvent.submit(form);
};

beforeEach(() => {
    h.user = { id: 5, name: 'Officer Ada' };
    h.perms = [];
    h.record = null;
    h.reads = [];
    h.answer = null;
    h.elections = [];
    h.positions = [];
    h.holders = [];
    h.rpc = [];
    h.failing = new Map();
    h.gate = null;
    h.confirms = [];
    h.toasts = [];
    h.refreshes = 0;
    onGone.mockReset();
    onOpenElection.mockReset();
});

// -----------------------------------------------------------------------------
describe('the record is the strict read: loading, gone, unavailable', () => {
    it('reads gov_election for this id: the crumb, the record led by its name, the status chip (an open vote pulses) and the office once, in the rules', async () => {
        await page(rec());
        expect(h.reads).toEqual(['gov_election&id=1']);
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Speaker election');
        expect(screen.getByTestId('government-record-status').className).toContain('animate-pulse-live');
        // The record leads with its name in the serif (as a bill, a motion and an order do), before anything else on the
        // page; the office is named once, in the rules.
        const title = screen.getByTestId('election-title');
        expect(title).toHaveTextContent(/^Speaker election$/);
        expect(title.className).toContain('font-serif');
        expect(screen.getByTestId('election-console').firstElementChild).toBe(screen.getByTestId('election-head'));
        expect(screen.getByTestId('election-head').firstElementChild).toBe(title);
        expect(screen.getAllByText('Speaker election')).toHaveLength(2);
        expect(screen.getByTestId('election-office')).toHaveTextContent(/^Speaker$/);
    });

    it('an abolished office says so in the rules; a runoff names the election it came from, linked', async () => {
        await page(rec({ office: { id: 3, name: 'Speaker', abolished: true }, parent: { id: 7, title: 'Speaker election (first round)' }, parentElectionId: 7 }));
        expect(screen.getByTestId('election-office')).toHaveTextContent('Speaker (abolished)');
        fireEvent.click(within(screen.getByTestId('election-head')).getByRole('button', { name: 'Speaker election (first round)' }));
        expect(onOpenElection).toHaveBeenCalledWith(7);
    });

    it('a 404 is the ONE gone: the page hands back to its list', async () => {
        h.answer = async () => { throw Object.assign(new Error('gone'), { status: 404 }); };
        await page(null);
        await waitFor(() => expect(onGone).toHaveBeenCalledTimes(1));
    });

    it('any other failure says it could not be read and offers to try again, never "gone"', async () => {
        h.answer = async () => { throw Object.assign(new Error('boom'), { status: 500 }); };
        await page(null);
        expect(await screen.findByTestId('election-unavailable')).toHaveTextContent("This election couldn't be read.");
        expect(onGone).not.toHaveBeenCalled();
        h.answer = null;
        h.record = rec();
        fireEvent.click(button('Try again'));
        expect(await screen.findByTestId('election-console')).toBeInTheDocument();
    });

    it('a body that is not a record is a failed read, never drawn', async () => {
        h.answer = async () => ({ election: { id: 2, title: 'Not this one', status: 'Voting' } });
        await page(null);
        expect(await screen.findByTestId('election-unavailable')).toBeInTheDocument();
    });

    it('a Government relay naming this election reads it again; one naming another does not', async () => {
        await page(rec());
        expect(h.reads).toHaveLength(1);
        act(() => { window.dispatchEvent(new CustomEvent(GOVERNMENT_UPDATE_EVENT, { detail: { kind: 'election', id: 2 } })); });
        expect(h.reads).toHaveLength(1);
        act(() => { window.dispatchEvent(new CustomEvent(GOVERNMENT_UPDATE_EVENT, { detail: { kind: 'election', id: 1 } })); });
        await waitFor(() => expect(h.reads).toHaveLength(2));
    });
});

// -----------------------------------------------------------------------------
describe('the booth (1g): the honest secrecy line, a blank ballot every time, absent for a non-voter', () => {
    it('a voter who has not voted gets the booth, with the secrecy line word for word', async () => {
        h.perms = [PARTICIPATE];
        await page(rec({ votingEnd: inFuture(2 * DAY + HOUR) }));
        const booth = screen.getByTestId('booth');
        expect(within(booth).getByTestId('booth-secrecy')).toHaveTextContent(SECRECY);
        expect(booth).not.toHaveTextContent(/cannot be traced|anonymous/);
        expect(within(booth).getByTestId('booth-rule')).toHaveTextContent('One seat. Pick one. You can change your mind until polls close.');
        expect(within(booth).getByTestId('booth-left')).toHaveTextContent('2 days left');
        expect(within(booth).getByText('"Same again, with receipts."')).toBeInTheDocument();
        expect(within(booth).getByText('No statement given')).toBeInTheDocument();
    });

    it('casts the one choice, clears the ballot, reads the inbox again and the record again', async () => {
        h.perms = [PARTICIPATE];
        const inbox = vi.fn();
        window.addEventListener(INBOX_REFRESH_EVENT, inbox);
        await page(rec({ votingEnd: inFuture(DAY) }));
        fireEvent.click(screen.getByRole('radio', { name: /Cdr Vale/ }));
        h.record = rec({ votingEnd: inFuture(DAY) }, { me: { hasVoted: true, sealed: false, mayProject: false } });
        fireEvent.click(screen.getByTestId('booth-cast'));
        await waitFor(() => expect(h.rpc).toEqual([{ action: 'gov:cast_election_vote', payload: { electionId: 1, selections: [{ candidateId: 11 }] } }]));
        expect(inbox).toHaveBeenCalledTimes(1);
        window.removeEventListener(INBOX_REFRESH_EVENT, inbox);
        expect(await screen.findByTestId('booth-done')).toHaveTextContent('Your vote is in');
        expect(screen.queryByTestId('booth')).toBeNull();
    });

    it('a cast whose re-read fails stands as cast: never a blank ballot again after "Your vote is in", and the page says it could not refresh', async () => {
        h.perms = [PARTICIPATE];
        await page(rec({ votingEnd: inFuture(DAY) }));
        fireEvent.click(screen.getByRole('radio', { name: /Cdr Vale/ }));
        h.answer = async () => { throw Object.assign(new Error('boom'), { status: 500 }); };
        fireEvent.click(screen.getByTestId('booth-cast'));
        await waitFor(() => expect(h.rpc).toHaveLength(1));
        await waitFor(() => expect(h.reads).toHaveLength(2));
        // The booth's own card is the answer, no toast.
        expect(await screen.findByTestId('booth-done')).toHaveTextContent('Your vote is in');
        expect(h.toasts).toEqual([]);
        expect(screen.queryByTestId('booth')).toBeNull();
        expect(screen.queryByRole('radio')).toBeNull();
        const stale = await screen.findByTestId('election-stale');
        expect(stale).toHaveTextContent("Couldn't refresh this election.");
        // Try again: the read lands, and the record (not the page's memory of the cast) says what stands.
        h.answer = null;
        h.record = rec({ votingEnd: inFuture(DAY) }, { me: { hasVoted: true, sealed: false, mayProject: false } });
        fireEvent.click(within(stale).getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(screen.queryByTestId('election-stale')).toBeNull());
        expect(screen.getByTestId('booth-done')).toBeInTheDocument();
        expect(screen.getByTestId('booth-change')).toBeInTheDocument();
    });

    it('after voting: Change opens a BLANK ballot (never the past choice); Keep my vote closes it; nothing of a ballot is kept', async () => {
        h.perms = [PARTICIPATE];
        const end = inFuture(DAY);
        await page(rec({ votingEnd: end }, { me: { hasVoted: true, sealed: false, mayProject: false } }));
        expect(screen.getByTestId('booth-done-line')).toHaveTextContent(`Change it any time before ${zoned(end)}. After that it's sealed.`);
        fireEvent.click(screen.getByTestId('booth-change'));
        expect(screen.getByTestId('booth-blank')).toBeInTheDocument();
        for (const radio of screen.getAllByRole('radio')) expect(radio).not.toBeChecked();
        // Pick one, keep the old vote instead, open Change again: blank again.
        fireEvent.click(screen.getByRole('radio', { name: /CPO Okonkwo/ }));
        fireEvent.click(button('Keep my vote'));
        expect(screen.queryByTestId('booth')).toBeNull();
        fireEvent.click(screen.getByTestId('booth-change'));
        for (const radio of screen.getAllByRole('radio')) expect(radio).not.toBeChecked();
        // Cast the change: blank again on the next Change.
        fireEvent.click(screen.getByRole('radio', { name: /CPO Okonkwo/ }));
        fireEvent.click(screen.getByTestId('booth-cast'));
        await waitFor(() => expect(h.rpc).toHaveLength(1));
        fireEvent.click(await screen.findByTestId('booth-change'));
        for (const radio of screen.getAllByRole('radio')) expect(radio).not.toBeChecked();
    });

    it('a sealed ballot has no Change, and says why', async () => {
        h.perms = [PARTICIPATE];
        await page(rec({ votingEnd: inFuture(DAY) }, { me: { hasVoted: true, sealed: true, mayProject: false } }));
        expect(screen.queryByTestId('booth-change')).toBeNull();
        expect(screen.getByTestId('booth-done-line')).toHaveTextContent("Your ballot is sealed because you read the running count, so it can't be changed.");
    });

    it('closed polls: no booth, no Change, in words, before the clock records it', async () => {
        h.perms = [PARTICIPATE];
        const a = await page(rec({ votingEnd: inFuture(-60_000) }));
        expect(screen.queryByTestId('booth')).toBeNull();
        expect(screen.getByTestId('booth-closed')).toHaveTextContent('Voting has closed.');
        a.unmount();
        await page(rec({ votingEnd: inFuture(-60_000) }, { me: { hasVoted: true, sealed: false, mayProject: false } }));
        expect(screen.queryByTestId('booth-change')).toBeNull();
        expect(screen.getByTestId('booth-closed')).toHaveTextContent('Your vote is in. Voting has closed, so it can no longer be changed.');
    });

    it('absent for a member without gov:participate, and outside Voting', async () => {
        h.perms = [];
        const a = await page(rec({ votingEnd: inFuture(DAY) }));
        expect(screen.queryByTestId('booth')).toBeNull();
        expect(screen.queryByTestId('booth-done')).toBeNull();
        expect(screen.queryByTestId('booth-closed')).toBeNull();
        a.unmount();
        h.perms = [PARTICIPATE];
        await page(rec({ status: 'Candidacy' }));
        expect(screen.queryByTestId('booth')).toBeNull();
    });

    it('the server says the polls closed: the booth closes and the record is read again', async () => {
        h.perms = [PARTICIPATE];
        h.failing.set('gov:cast_election_vote', 'Voting has closed.');
        await page(rec({ votingEnd: inFuture(HOUR) }));
        fireEvent.click(screen.getByRole('radio', { name: /Cdr Vale/ }));
        h.record = rec({ status: 'Counting', votingEnd: inFuture(HOUR) });
        fireEvent.click(screen.getByTestId('booth-cast'));
        await waitFor(() => expect(h.reads.length).toBeGreaterThan(1));
        // The page re-read the record: the poll is closed, so the booth is gone.
        await waitFor(() => expect(screen.queryByTestId('booth')).toBeNull());
    });

    it('a ranked ballot ranks through the kit, may leave a candidate out, and sends the order', async () => {
        h.perms = [PARTICIPATE];
        await page(rec({ electionType: ElectionType.Preferential, votingEnd: inFuture(DAY) }));
        expect(screen.getByTestId('booth-rule')).toHaveTextContent('Rank as many as you like, first choice on top.');
        fireEvent.click(button('Rank CPO Okonkwo'));
        fireEvent.click(button('Rank Cdr Vale'));
        fireEvent.click(button('Move Cdr Vale up'));
        fireEvent.click(screen.getByTestId('booth-cast'));
        await waitFor(() => expect(h.rpc[0]).toEqual({ action: 'gov:cast_election_vote', payload: { electionId: 1, selections: [{ candidateId: 11, rankOrder: 1 }, { candidateId: 12, rankOrder: 2 }] } }));
    });

    it('an approval ballot sends every approved candidate', async () => {
        h.perms = [PARTICIPATE];
        await page(rec({ electionType: ElectionType.Approval, votingEnd: inFuture(DAY) }));
        fireEvent.click(screen.getByRole('checkbox', { name: /Cdr Vale/ }));
        fireEvent.click(screen.getByRole('checkbox', { name: /CPO Okonkwo/ }));
        fireEvent.click(screen.getByTestId('booth-cast'));
        await waitFor(() => expect(h.rpc[0]).toEqual({ action: 'gov:cast_election_vote', payload: { electionId: 1, selections: [{ candidateId: 11 }, { candidateId: 12 }] } }));
    });
});

// -----------------------------------------------------------------------------
describe('turnout and the quorum line (every gov:view holder); no percentage when it is unknown', () => {
    it('a known turnout draws its figure and the quorum line, said in words', async () => {
        await page(rec({ minVoterTurnoutPct: 35 }, { turnout: { state: 'ok', data: { voters: 156, electorate: 412, electorateSource: 'snapshot', percent: 37.9, quorumPct: 35, reached: true } } }));
        expect(screen.getByTestId('turnout-percent')).toHaveTextContent('37.9%');
        expect(screen.getByTestId('turnout-line')).toHaveTextContent('Turnout · 156 of 412');
        expect(screen.getByTestId('turnout-quorum')).toHaveTextContent('Quorum 35% · reached');
        expect(screen.getByTestId('level-marker')).toBeInTheDocument();
    });

    it('with no quorum the turnout is the kit LevelBar as a share: the accent fill, no quorum line, no level tone', async () => {
        await page(rec({}, { turnout: { state: 'ok', data: { voters: 156, electorate: 412, electorateSource: 'snapshot', percent: 37.9, quorumPct: null, reached: null } } }));
        const share = screen.getByTestId('turnout-share');
        expect(share).toHaveAttribute('data-tone', 'share');
        expect(screen.queryByTestId('level-marker')).toBeNull();
        const fill = within(share).getByTestId('level-fill');
        expect(fill).toHaveClass('bg-accent');
        // A percentage reads back to six significant digits, as a browser's CSSOM gives it.
        expect(fill.style.width).toMatch(/%$/);
        expect(parseFloat(fill.style.width)).toBeCloseTo((156 / 412) * 100, 3);
    });

    it('an electorate it could not count (saturated or failed) gives NO percentage and says so', async () => {
        await page(rec({ minVoterTurnoutPct: 35 }, { turnout: { state: 'ok', data: { voters: 40, electorate: null, electorateSource: null, percent: null, quorumPct: 35, reached: null } } }));
        expect(screen.queryByTestId('turnout-percent')).toBeNull();
        expect(screen.getByTestId('turnout-unknown')).toHaveTextContent('40 have voted. The electorate couldn\'t be counted, so there is no percentage.');
        expect(screen.getByTestId('election-turnout')).not.toHaveTextContent(/\d+(\.\d)?%\s*Turnout/);
        expect(screen.getByTestId('turnout-quorum')).toHaveTextContent('Quorum 35% · not known yet');
    });

    it('a turnout read that failed says "Couldn\'t check", never 0', async () => {
        await page(rec({}, { turnout: { state: 'unavailable' } }));
        expect(screen.getByTestId('turnout-unavailable')).toHaveTextContent("Couldn't check the turnout.");
        expect(screen.getByTestId('election-turnout')).not.toHaveTextContent(/\b0%/);
    });

    it('a KNOWN electorate of nobody is said as it is, never as one that could not be counted', async () => {
        await page(rec({}, { turnout: { state: 'ok', data: { voters: 0, electorate: 0, electorateSource: 'live', percent: null, quorumPct: null, reached: null } } }));
        expect(screen.getByTestId('turnout-unknown')).toHaveTextContent('Nobody has voted. Nobody can vote now, so there is no percentage.');
        expect(screen.getByTestId('election-turnout')).not.toHaveTextContent(/couldn't be counted/);
    });

    it('a live electorate is said as who can vote now', async () => {
        await page(rec({}, { turnout: { state: 'ok', data: { voters: 3, electorate: 12, electorateSource: 'live', percent: 25, quorumPct: null, reached: null } } }));
        expect(screen.getByTestId('turnout-line')).toHaveTextContent('3 of 12 who can vote now');
    });
});

// -----------------------------------------------------------------------------
describe('"If it closed now": only when the server says mayProject, only after the reveal that seals the ballot', () => {
    const projection: GovElectionProjection = {
        electionId: 1, asOf: inFuture(0), voters: 2, electorate: 4, decision: 'Counted', outcome: 'elected', reason: null,
        results: [{ candidateId: 11, votes: 2, percent: 66.7 }, { candidateId: 12, votes: 1, percent: 33.3 }], winners: [11], runoffSeeds: [], sealed: true,
    };

    it('absent without mayProject, whatever the viewer holds', async () => {
        h.perms = [OFFICER, PARTICIPATE];
        await page(rec({ votingEnd: inFuture(DAY) }));
        expect(screen.queryByTestId('projection')).toBeNull();
        expect(h.reads.some((s) => s.startsWith('gov_election_projection'))).toBe(false);
    });

    it('with mayProject: nothing is read until the reveal, which says it seals the ballot; then the sentence and the bars', async () => {
        h.perms = [OFFICER, PARTICIPATE];
        await page(rec({ votingEnd: inFuture(DAY), minVoteThresholdPct: 50 }, { me: { hasVoted: true, sealed: false, mayProject: true } }));
        expect(screen.getByTestId('projection-warning')).toHaveTextContent("Reading the running count seals your own ballot. You won't be able to change your vote after.");
        // The reveal says the reader gives up deciding the election (COUNT_SEEN), in its words and on its button.
        expect(screen.getByTestId('projection-decide-warning')).toHaveTextContent("Reading the running count means you can no longer close, reschedule, cancel, void or certify this election. Another electoral officer or a government administrator will have to.");
        expect(screen.getByTestId('projection-reveal')).toHaveTextContent(/^Seal my ballot, read it and stop deciding$/);
        expect(h.reads.some((s) => s.startsWith('gov_election_projection'))).toBe(false);
        expect(screen.queryAllByTestId('candidate-count')).toHaveLength(0);
        h.answer = async (subset) => (subset.startsWith('gov_election_projection') ? projection : rec({ votingEnd: inFuture(DAY), minVoteThresholdPct: 50 }, { me: { hasVoted: true, sealed: true, mayProject: true } }));
        fireEvent.click(screen.getByTestId('projection-reveal'));
        expect(await screen.findByTestId('projection-sentence')).toHaveTextContent('Cdr Vale wins on the first count with 66.7%, above the 50% threshold, so no runoff is needed.');
        expect(h.reads).toContain('gov_election_projection&id=1');
        expect(screen.getAllByTestId('candidate-count')).toHaveLength(2);
        // The record is read again: the ballot is sealed, Change is gone.
        await waitFor(() => expect(screen.getByTestId('booth-done-line')).toHaveTextContent('sealed'));
        expect(screen.queryByTestId('booth-change')).toBeNull();
    });

    it('a reveal that fails still reads the record again for a voted officer (the server seals BEFORE it reads): Change goes', async () => {
        h.perms = [OFFICER, PARTICIPATE];
        await page(rec({ votingEnd: inFuture(DAY) }, { me: { hasVoted: true, sealed: false, mayProject: true } }));
        expect(screen.getByTestId('booth-change')).toBeInTheDocument();
        h.answer = async (subset) => {
            if (subset.startsWith('gov_election_projection')) throw Object.assign(new Error('boom'), { status: 500 });
            return rec({ votingEnd: inFuture(DAY) }, { me: { hasVoted: true, sealed: true, mayProject: true } });
        };
        fireEvent.click(screen.getByTestId('projection-reveal'));
        expect(await screen.findByTestId('projection-refused')).toHaveTextContent("Couldn't read the running count. Try again.");
        await waitFor(() => expect(h.reads.filter((s) => s.startsWith('gov_election&'))).toHaveLength(2));
        await waitFor(() => expect(screen.queryByTestId('booth-change')).toBeNull());
        expect(screen.getByTestId('booth-done-line')).toHaveTextContent('sealed');
    });

    it('a body of the wrong shape is a failed reveal, and the record is read again just the same', async () => {
        h.perms = [OFFICER, PARTICIPATE];
        await page(rec({ votingEnd: inFuture(DAY) }, { me: { hasVoted: true, sealed: false, mayProject: true } }));
        h.answer = async (subset) => (subset.startsWith('gov_election_projection') ? { nope: true } : rec({ votingEnd: inFuture(DAY) }, { me: { hasVoted: true, sealed: true, mayProject: true } }));
        fireEvent.click(screen.getByTestId('projection-reveal'));
        expect(await screen.findByTestId('projection-refused')).toBeInTheDocument();
        await waitFor(() => expect(h.reads.filter((s) => s.startsWith('gov_election&'))).toHaveLength(2));
    });

    it('a ballot already sealed: no warning about sealing it, and the reveal just reads it', async () => {
        h.perms = [OFFICER, PARTICIPATE];
        await page(rec({ votingEnd: inFuture(DAY) }, { me: { hasVoted: true, sealed: true, mayProject: true } }));
        expect(screen.getByTestId('booth-done-line')).toHaveTextContent("Your ballot is sealed because you read the running count, so it can't be changed.");
        expect(screen.getByTestId('projection')).not.toHaveTextContent(/seals your own ballot/);
        expect(screen.getByTestId('projection-reveal')).toHaveTextContent(/^Read it and stop deciding this election$/);
        expect(screen.getByTestId('projection-decide-warning')).toHaveTextContent(/no longer close, reschedule, cancel, void or certify this election/);
    });

    it('an officer who has not voted is not warned about a ballot they do not have', async () => {
        h.perms = [OFFICER];
        await page(rec({ votingEnd: inFuture(DAY) }, { me: { hasVoted: false, sealed: false, mayProject: true } }));
        expect(screen.getByTestId('projection-warning')).toHaveTextContent("Voters and candidates don't see it until the polls close.");
        expect(screen.getByTestId('projection-decide-warning')).toHaveTextContent("Reading the running count means you can no longer close, reschedule, cancel, void or certify this election. Another electoral officer or a government administrator will have to.");
        expect(screen.getByTestId('projection-reveal')).toHaveTextContent(/^Read it and stop deciding this election$/);
    });

    it('a 429 and a 404 are said in words', async () => {
        h.perms = [OFFICER];
        await page(rec({ votingEnd: inFuture(DAY) }, { me: { hasVoted: false, sealed: false, mayProject: true } }));
        h.answer = async () => { throw Object.assign(new Error('slow down'), { status: 429 }); };
        fireEvent.click(screen.getByTestId('projection-reveal'));
        expect(await screen.findByTestId('projection-refused')).toHaveTextContent(GOV_PROJECTION_RATE_LIMITED);
        h.answer = async () => { throw Object.assign(new Error('gone'), { status: 404 }); };
        fireEvent.click(screen.getByTestId('projection-reveal'));
        await waitFor(() => expect(screen.getByTestId('projection-refused')).toHaveTextContent("The running count isn't open to you now."));
    });
});

// -----------------------------------------------------------------------------
describe('certification: only on a count, only by an officer who is not standing', () => {
    it('an officer who is not a candidate certifies a Counted result through the dialog, once', async () => {
        h.perms = [OFFICER];
        await page(counted());
        expect(screen.getByTestId('election-certification')).toHaveTextContent('I certify this count as accurate and the election as properly conducted.');
        fireEvent.click(screen.getByTestId('certify'));
        expect(within(dialog()).getByText('Seats Cdr Vale. The result is final.')).toBeInTheDocument();
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Certify' }));
        await waitFor(() => expect(h.rpc).toEqual([{ action: 'gov:certify_results', payload: { electionId: 1 } }]));
        // The record re-reads and shows the certification: no toast.
        await waitFor(() => expect(h.reads).toHaveLength(2));
        expect(h.toasts).toEqual([]);
    });

    it('An act re-reads this election alone; the Government bundle is left to its own signal', async () => {
        h.perms = [OFFICER];
        await page(counted());
        const reads = h.reads.length;
        fireEvent.click(screen.getByTestId('certify'));
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Certify' }));
        await waitFor(() => expect(h.reads.length).toBe(reads + 1));
        expect(h.reads[h.reads.length - 1]).toMatch(/^gov_election&id=1/);
        await new Promise((r) => setTimeout(r, 0));
        expect(h.refreshes).toBe(0);
    });

    it('a candidate who is also an officer never sees certify, void or cancel for their own contest, and is told why', async () => {
        h.perms = [OFFICER];
        h.user = { id: 7, name: 'Cdr Vale' };
        const a = await page(counted());
        expect(screen.queryByTestId('certify')).toBeNull();
        expect(screen.queryByTestId('void')).toBeNull();
        expect(screen.getByTestId('certify-conflict')).toHaveTextContent("You're standing in this election, so another electoral officer must certify, void or cancel it.");
        a.unmount();
        // Closing the polls before their scheduled close is a government administrator's, so this officer holds it too.
        h.perms = [OFFICER, 'gov:admin'];
        await page(rec({ votingEnd: inFuture(DAY) }));
        noButton('Cancel election');
        expect(screen.getByTestId('officer-conflict')).toHaveTextContent("You're standing in this election");
        // Advancing and the schedule stay theirs.
        expect(button('Close polls')).toBeInTheDocument();
        expect(screen.getByLabelText('Voting closes')).toBeInTheDocument();
    });

    it('when the candidates could not be read, certify, void and cancel wait (fail closed), in words', async () => {
        h.perms = [OFFICER];
        await page(rec({ status: 'Counted', countOutcome: 'elected' }, { candidates: { state: 'unavailable' }, certifyBlocker: { state: 'unavailable' } }));
        expect(screen.queryByTestId('certify')).toBeNull();
        expect(screen.queryByTestId('void')).toBeNull();
        expect(screen.getByTestId('certify-conflict')).toHaveTextContent("Couldn't check whether you stand in this election");
    });

    it('a member without the officer permission sees no controls, and that it waits on an officer', async () => {
        h.perms = [PARTICIPATE];
        await page(counted());
        expect(screen.queryByTestId('certify')).toBeNull();
        expect(screen.queryByTestId('void')).toBeNull();
        expect(screen.queryByTestId('certify-conflict')).toBeNull();
        expect(screen.getByTestId('certify-waiting')).toBeInTheDocument();
    });

    it('the seat-rule blocker is said BEFORE the click, with Void as the way out and no Certify', async () => {
        h.perms = [OFFICER];
        for (const code of ['office_full', 'office_too_small', 'one_seat_per_chamber', 'not_electable', 'office_archived'] as const) {
            const r = counted();
            r.certifyBlocker = { state: 'ok', data: { code, words: CERTIFY_BLOCKER_WORDS[code] } };
            const a = await page(r);
            const blocker = screen.getByTestId('certify-blocker');
            expect(blocker, code).toHaveTextContent(CERTIFY_BLOCKER_WORDS[code]);
            expect(screen.queryByTestId('certify')).toBeNull();
            // The banner already names Void: the one way out sits under it, and no "If it's disputed" says it again.
            expect(within(blocker).getByTestId('void')).toBeInTheDocument();
            expect(screen.getByTestId('election-certification')).not.toHaveTextContent(/disputed/i);
            a.unmount();
        }
    });

    it('a blocker the read could not check leaves Certify (the server checks) and says so', async () => {
        h.perms = [OFFICER];
        const r = counted();
        r.certifyBlocker = { state: 'unavailable' };
        await page(r);
        expect(screen.getByTestId('certify-unchecked')).toBeInTheDocument();
        expect(screen.getByTestId('certify')).toBeInTheDocument();
    });

    it('a refusal keeps the dialog open with the server\'s words (a 409 in words)', async () => {
        h.perms = [OFFICER];
        h.failing.set('gov:certify_results', 'A winner already holds another seat in this chamber. Void it with a reason, or end that seat first.');
        await page(counted());
        fireEvent.click(screen.getByTestId('certify'));
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Certify' }));
        expect(await within(dialog()).findByText(/another seat in this chamber/)).toBeInTheDocument();
    });

    it('a legacy result is stamped (seats nobody); a certified one wears the framed signed line and no button', async () => {
        h.perms = [OFFICER];
        const a = await page(rec({ status: 'Concluded', countOutcome: null }, { candidates: { state: 'ok', data: [{ ...VALE, isWinner: true, votes: 3, percent: 100 }] } }));
        fireEvent.click(button('Certify the result'));
        expect(within(dialog()).getByText('Seats nobody. They were seated when it closed.')).toBeInTheDocument();
        a.unmount();
        await page(rec({ status: 'Concluded', countOutcome: 'elected', countedAt: inFuture(-DAY), certifiedAt: inFuture(-HOUR), certifiedBy: person(5, 'Officer Ada') }));
        const signed = screen.getByTestId('election-certified');
        expect(signed.querySelector('[data-signed-line]')).toHaveTextContent(/^Certified by Officer Ada$/);
        expect(within(signed).getByTestId('signed-at')).toHaveTextContent(zoned(inFuture(-HOUR)).slice(0, 10));
        noButton('Certify the result');
        expect(screen.queryByTestId('void')).toBeNull();
    });
});

// -----------------------------------------------------------------------------
describe('the count (1h): the tests in order; void, tie, runoff', () => {
    it('Counted: each test with its numbers, then the first count as plain bars (no count-up)', async () => {
        await page(counted({ minVoterTurnoutPct: 35, minVoteThresholdPct: 50 }, [{ ...VALE, votes: 30, percent: 71.4, isWinner: true }, { ...OKONKWO, votes: 12, percent: 28.6, isWinner: false }]));
        expect(screen.getByTestId('count-test-stood')).toHaveTextContent('2 stood · 2 required');
        expect(screen.getByTestId('count-test-stood')).toHaveAttribute('data-verdict', 'passed');
        expect(screen.getByTestId('count-test-threshold')).toHaveTextContent('Top was 71.4% · 50% needed');
        expect(screen.getByTestId('count-test-fired')).toHaveTextContent('So the count elects the winner');
        expect(screen.getByTestId('count-sentence')).toHaveTextContent('Cdr Vale won the count with 71.4%.');
        const bars = screen.getAllByTestId('count-bar');
        expect(bars).toHaveLength(2);
        // v15 showed each candidate's votes: the count keeps them beside the share.
        expect(within(bars[0]).getByTestId('count-figure')).toHaveTextContent(/^30 · 71\.4%$/);
        expect(within(bars[1]).getByTestId('count-figure')).toHaveTextContent(/^12 · 28\.6%$/);
        expect(bars[0]).toHaveTextContent('"Same again, with receipts."');
        expect(within(bars[0]).getByTestId('count-winner')).toHaveTextContent('Won the count');
        expect(screen.getByTestId('first-count')).toHaveTextContent('First count · 156 ballots');
        expect(document.querySelector('[data-testid="first-count"] .sf-level-fill')).toBeNull();
    });

    it('a runoff names the top N and links to the runoff; the officer\'s next step is there', async () => {
        h.perms = [OFFICER];
        await page(rec({
            status: 'Runoff', countOutcome: 'runoff', minVoteThresholdPct: 50, allowRunoff: true, runoffTopN: 2, conclusionReason: 'No candidate reached 50% of the vote. A runoff was called.',
            runoff: { id: 2, title: 'Speaker runoff', status: 'Draft' },
        }, { candidates: { state: 'ok', data: [{ ...VALE, votes: 4, percent: 42 }, { ...OKONKWO, votes: 3, percent: 33 }, cand(13, 9, 'A. Kraus', { votes: 2, percent: 25 })] } }));
        expect(screen.getByTestId('count-test-threshold')).toHaveAttribute('data-verdict', 'not_met');
        const fired = screen.getByTestId('count-test-fired');
        expect(fired).toHaveTextContent('So the rule fires: runoff between the top 2');
        expect(fired).toHaveTextContent('Cdr Vale vs CPO Okonkwo');
        expect(fired).toHaveTextContent('Called');
        expect(screen.getByTestId('election-runoff')).toHaveTextContent('Set when its candidacy opens, or open it by hand, on its page.');
        fireEvent.click(button('Open the runoff'));
        expect(onOpenElection).toHaveBeenCalledWith(2);
    });

    it('the runoff card says its status in words (the page wears one chip), and the count leads with who went through', async () => {
        await page(rec({
            status: 'Runoff', countOutcome: 'runoff', minVoteThresholdPct: 50, allowRunoff: true, runoffTopN: 2, runoff: { id: 2, title: 'Speaker runoff', status: 'Draft' },
        }, { candidates: { state: 'ok', data: [{ ...VALE, votes: 4, percent: 42 }, { ...OKONKWO, votes: 3, percent: 33 }, cand(13, 9, 'A. Kraus', { votes: 2, percent: 25 })] } }));
        const card = screen.getByTestId('election-runoff');
        expect(within(card).getByTestId('election-runoff-status')).toHaveTextContent(/^Draft$/);
        expect(card.querySelector('[data-status]')).toBeNull();
        expect(screen.getByTestId('count-sentence')).toHaveTextContent('Nobody won outright, so it went to a runoff between Cdr Vale and CPO Okonkwo.');
    });

    it('a tie voids the result, in the count\'s own words', async () => {
        await page(rec({ status: 'Void', countOutcome: 'tie', conclusionReason: '2 candidates tied for the last seat.' }, { candidates: { state: 'ok', data: [{ ...VALE, votes: 3, percent: 50 }, { ...OKONKWO, votes: 3, percent: 50 }] } }));
        const fired = screen.getByTestId('count-test-fired');
        expect(fired).toHaveTextContent('A tie for the last seat, so the result is void');
        expect(fired).toHaveTextContent('2 candidates tied for the last seat.');
        expect(screen.getByTestId('election-void')).toHaveTextContent('Void: nobody is seated');
        expect(document.querySelectorAll('[data-winner]')).toHaveLength(0);
    });

    it('below quorum the count voids it, the quorum test not met', async () => {
        await page(rec({ status: 'Void', countOutcome: 'no_quorum', minVoterTurnoutPct: 35, conclusionReason: 'Turnout was 20.0%. The quorum is 35%.' }, {
            turnout: { state: 'ok', data: { voters: 2, electorate: 10, electorateSource: 'snapshot', percent: 20, quorumPct: 35, reached: false } },
        }));
        expect(screen.getByTestId('count-test-quorum')).toHaveAttribute('data-verdict', 'not_met');
        expect(screen.getByTestId('count-test-quorum')).toHaveTextContent('20% · 35% required');
        expect(screen.getByTestId('count-test-fired')).toHaveTextContent('Below quorum, so the result is void');
    });

    it('an officer\'s void is a signed act with the reason, not a rule', async () => {
        await page(rec({
            status: 'Void', countOutcome: 'elected', concludedAt: inFuture(-HOUR), conclusionReason: 'The winner stood down.',
            actors: { candidacyOpened: null, nominationsClosed: null, votingOpened: null, pollsClosed: null, ended: { by: 'person', person: person(5, 'Officer Ada') } },
        }));
        const voided = screen.getByTestId('election-void');
        expect(voided.querySelector('[data-signed-line]')).toHaveTextContent('Voided by Officer Ada');
        expect(screen.getByTestId('election-reason')).toHaveTextContent('"The winner stood down."');
        expect(screen.queryByTestId('count-test-fired')).toBeNull();
    });

    it('counts appear only once the count has landed: never while voting, even if a count rode along', async () => {
        const a = await page(rec({ votingEnd: inFuture(DAY) }, { candidates: { state: 'ok', data: [{ ...VALE, votes: 7, percent: 70 }, OKONKWO] } }));
        expect(screen.queryAllByTestId('candidate-count')).toHaveLength(0);
        expect(screen.queryByTestId('election-count')).toBeNull();
        a.unmount();
        await page(counted());
        // Once counted the first count is the ONE list of who stood (1h): no second list of the same people under it.
        expect(screen.getAllByTestId('count-bar')).toHaveLength(2);
        expect(screen.queryAllByTestId('candidate-count')).toHaveLength(0);
        expect(screen.queryByTestId('election-ballot')).toBeNull();
        expect(screen.queryAllByTestId('candidate')).toHaveLength(0);
    });

    it('a Counted winner has won the count; a certified one is elected; a candidate gone reads as a former member', async () => {
        const a = await page(counted());
        expect(screen.getAllByText('Won the count').length).toBeGreaterThan(0);
        a.unmount();
        await page(rec({ status: 'Concluded', countOutcome: 'elected', countedAt: inFuture(-DAY), certifiedAt: inFuture(-HOUR), certifiedBy: null }, {
            candidates: { state: 'ok', data: [{ ...VALE, isWinner: true, votes: 3, percent: 75 }, { id: 12, person: null, statement: null, declaredAt: inFuture(-DAY), votes: 1, percent: 25 }] },
        }));
        expect(within(screen.getAllByTestId('count-bar')[0]).getByTestId('count-winner')).toHaveTextContent('Elected');
        expect(screen.getByTestId('count-sentence')).toHaveTextContent('Cdr Vale was elected with 75%.');
        expect(screen.getAllByTestId('count-bar')[1]).toHaveTextContent('a former member');
    });

    it('a share the count could not give reads "Not counted", never as none or zero', async () => {
        await page(counted({}, [{ ...VALE, votes: 30, percent: 71.4, isWinner: true }, { ...OKONKWO, votes: null, percent: null, isWinner: false }]));
        expect(within(screen.getAllByTestId('count-bar')[1]).getByTestId('count-figure')).toHaveTextContent(/^Not counted$/);
        expect(screen.getByTestId('first-count')).not.toHaveTextContent(/None/);
    });

    it('the tests stop where the count stopped: a test after the one that failed is never drawn with a verdict', async () => {
        // Too few stood: the count voided it there, so neither the quorum nor the threshold was ever tested.
        const a = await page(rec({ status: 'Void', countOutcome: 'inconclusive', minCandidates: 3, minVoterTurnoutPct: 35, minVoteThresholdPct: 50, conclusionReason: '2 candidates stood. The election needs 3.' }, {
            candidates: { state: 'ok', data: [{ ...VALE, votes: 3, percent: 75 }, { ...OKONKWO, votes: 1, percent: 25 }] },
            turnout: { state: 'ok', data: { voters: 4, electorate: 10, electorateSource: 'snapshot', percent: 40, quorumPct: 35, reached: true } },
        }));
        expect(screen.getByTestId('count-test-stood')).toHaveAttribute('data-verdict', 'not_met');
        expect(screen.queryByTestId('count-test-quorum')).toBeNull();
        expect(screen.queryByTestId('count-test-threshold')).toBeNull();
        expect(screen.getByTestId('count-test-fired')).toHaveTextContent('No clear winner, so the result is void');
        a.unmount();
        // Below quorum: the threshold was never tested.
        const b = await page(rec({ status: 'Void', countOutcome: 'no_quorum', minVoterTurnoutPct: 35, minVoteThresholdPct: 50 }, {
            candidates: { state: 'ok', data: [{ ...VALE, votes: 2, percent: 100 }, { ...OKONKWO, votes: 0, percent: 0 }] },
            turnout: { state: 'ok', data: { voters: 2, electorate: 10, electorateSource: 'snapshot', percent: 20, quorumPct: 35, reached: false } },
        }));
        expect(screen.queryByTestId('count-test-threshold')).toBeNull();
        b.unmount();
        // "No clear winner" with the threshold cleared: the count could not separate them before the threshold.
        await page(rec({ status: 'Void', countOutcome: 'inconclusive', minVoteThresholdPct: 50, conclusionReason: 'The count could not separate the candidates.' }, {
            candidates: { state: 'ok', data: [{ ...VALE, votes: 3, percent: 60 }, { ...OKONKWO, votes: 2, percent: 40 }] },
        }));
        expect(screen.getByTestId('count-test-stood')).toHaveAttribute('data-verdict', 'passed');
        expect(screen.queryByTestId('count-test-threshold')).toBeNull();
        expect(screen.getByTestId('count-sentence')).toHaveTextContent('The result is void. Nobody is seated.');
    });
});

// -----------------------------------------------------------------------------
describe('where the certification sits: in the count on a phone, beside it from lg', () => {
    const real = window.matchMedia;
    const screenWide = (wide: boolean) => {
        window.matchMedia = ((q: string) => ({
            matches: wide && /min-width:\s*1024px/.test(q), media: q, onchange: null,
            addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
        })) as unknown as typeof window.matchMedia;
    };
    afterEach(() => { window.matchMedia = real; });

    it('on a phone the certification and the runoff come straight after the tests, before the first count', async () => {
        h.perms = [OFFICER];
        screenWide(false);
        await page(counted());
        const count = screen.getByTestId('election-count');
        const certification = within(count).getByTestId('election-certification');
        const tests = within(count).getByTestId('count-test-fired');
        const first = within(count).getByTestId('first-count');
        expect(tests.compareDocumentPosition(certification) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(certification.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(screen.getAllByTestId('election-certification')).toHaveLength(1);
        expect(within(screen.getByRole('complementary', { name: 'About this election' })).queryByTestId('election-certification')).toBeNull();
    });

    it('from lg it stands in the rail beside the count, once', async () => {
        h.perms = [OFFICER];
        screenWide(true);
        await page(counted());
        expect(within(screen.getByTestId('election-count')).queryByTestId('election-certification')).toBeNull();
        expect(within(screen.getByRole('complementary', { name: 'About this election' })).getByTestId('election-certification')).toBeInTheDocument();
        expect(screen.getAllByTestId('election-certification')).toHaveLength(1);
    });
});

// -----------------------------------------------------------------------------
describe('void and cancel take a written reason', () => {
    it('Void refuses an empty reason, then sends the trimmed one', async () => {
        h.perms = [OFFICER];
        await page(counted());
        fireEvent.click(screen.getByTestId('void'));
        submitDialog();
        expect(await within(dialog()).findByText('Give a reason.')).toBeInTheDocument();
        fireEvent.change(within(dialog()).getByRole('textbox', { name: /Reason/ }), { target: { value: '  The winner stood down.  ' } });
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Void result' }));
        await waitFor(() => expect(h.rpc).toEqual([{ action: 'gov:void_election', payload: { electionId: 1, reason: 'The winner stood down.' } }]));
    });

    it('Cancel sends gov:cancel_election with the reason, from Draft, Candidacy and Voting', async () => {
        h.perms = [OFFICER];
        for (const status of ['Draft', 'Candidacy', 'Voting']) {
            h.rpc = [];
            const { unmount } = await page(rec({ status, votingEnd: inFuture(DAY) }));
            fireEvent.click(button('Cancel election'));
            fireEvent.change(within(dialog()).getByRole('textbox', { name: /Reason/ }), { target: { value: 'Called in error' } });
            fireEvent.click(within(dialog()).getByRole('button', { name: 'Cancel election' }));
            await waitFor(() => expect(h.rpc).toEqual([{ action: 'gov:cancel_election', payload: { electionId: 1, reason: 'Called in error' } }]));
            unmount();
        }
    });

    it('a stale status comes back as the server\'s refusal, in the dialog, with nothing refreshed', async () => {
        h.perms = [OFFICER];
        h.failing.set('gov:cancel_election', 'This election can no longer be cancelled.');
        await page(rec({ votingEnd: inFuture(DAY) }));
        const reads = h.reads.length;
        fireEvent.click(button('Cancel election'));
        fireEvent.change(within(dialog()).getByRole('textbox', { name: /Reason/ }), { target: { value: 'Too late' } });
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Cancel election' }));
        expect(await within(dialog()).findByText('This election can no longer be cancelled.')).toBeInTheDocument();
        expect(h.refreshes).toBe(0);
        expect(h.reads).toHaveLength(reads);
    });

    it('a void refused on a stale status keeps the dialog open with the server\'s words, and refreshes nothing', async () => {
        h.perms = [OFFICER];
        h.failing.set('gov:void_election', 'This result can no longer be voided.');
        await page(counted());
        const reads = h.reads.length;
        fireEvent.click(screen.getByTestId('void'));
        fireEvent.change(within(dialog()).getByRole('textbox', { name: /Reason/ }), { target: { value: 'Disputed' } });
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Void result' }));
        expect(await within(dialog()).findByText('This result can no longer be voided.')).toBeInTheDocument();
        expect(h.refreshes).toBe(0);
        expect(h.reads).toHaveLength(reads);
    });

    it('a write whose re-read fails keeps the record and says it could not refresh (never "Syncing" that just stops)', async () => {
        h.perms = [OFFICER];
        await page(counted());
        h.answer = async () => { throw Object.assign(new Error('boom'), { status: 503 }); };
        fireEvent.click(screen.getByTestId('certify'));
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Certify' }));
        await waitFor(() => expect(h.rpc).toEqual([{ action: 'gov:certify_results', payload: { electionId: 1 } }]));
        expect(await screen.findByTestId('election-stale')).toHaveTextContent("Couldn't refresh this election. What you see may be out of date.");
        expect(screen.getByTestId('election-console')).toBeInTheDocument();
    });
});

// -----------------------------------------------------------------------------
describe('the flag line and a stopped count', () => {
    it('an officer reads the reason and what clears it; a member the reason only', async () => {
        h.perms = [OFFICER];
        const flagged = rec({ status: 'Candidacy', flagReason: 'too_few_candidates', flaggedAt: inFuture(-HOUR) });
        const a = await page(flagged);
        expect(screen.getByTestId('election-flag')).toHaveTextContent('Fewer candidates stood than this election needs. Give nominations more time or cancel it.');
        a.unmount();
        h.perms = [PARTICIPATE];
        await page(flagged);
        expect(screen.getByTestId('election-flag')).not.toHaveTextContent('Give nominations more time');
    });

    it('a stuck count: Count again (when it can finish) and Cancel; a running one offers nothing', async () => {
        h.perms = [OFFICER];
        const a = await page(rec({ status: 'Counting', flagReason: 'missed' }));
        fireEvent.click(button('Count again'));
        await waitFor(() => expect(h.rpc).toEqual([{ action: 'gov:advance_election', payload: { electionId: 1 } }]));
        expect(h.confirms[0]).toEqual(expect.objectContaining({ title: 'Count again?', message: 'The ballots are counted again from the start.' }));
        expect(button('Cancel election')).toBeInTheDocument();
        a.unmount();
        const b = await page(rec({ status: 'Counting', flagReason: 'electorate_unknown', minVoterTurnoutPct: 40 }));
        noButton('Count again');
        expect(button('Cancel election')).toBeInTheDocument();
        b.unmount();
        await page(rec({ status: 'Counting' }));
        noButton('Count again');
        noButton('Cancel election');
    });
});

// -----------------------------------------------------------------------------
describe('the record: who moved a step and how early', () => {
    it('reads "Polls closed early by <name>, <n> before schedule", the clock as itself, a gone member as a former member', async () => {
        const votingEnd = inFuture(2 * DAY);
        const closed = new Date(Date.parse(votingEnd) - 2 * DAY).toISOString();
        await page(counted({
            votingEnd, pollsClosedAt: closed, countedAt: closed, nominationsClosedAt: inFuture(-5 * DAY),
            actors: { candidacyOpened: null, nominationsClosed: { by: 'clock' }, votingOpened: { by: 'person', person: null }, pollsClosed: { by: 'person', person: person(7, 'Cdr Vale') }, ended: null },
            votingOpenedAt: inFuture(-4 * DAY),
        }));
        const record = screen.getByRole('region', { name: 'Record' });
        expect(record).toHaveTextContent('Polls closed early by Cdr Vale, 2 days before schedule');
        expect(record).toHaveTextContent('Nominations closed automatically');
        expect(record).toHaveTextContent('Voting opened by a former member');
        expect(record).toHaveTextContent('Votes counted');
        expect(ZONE).not.toBe('');
        expect(within(record).getAllByText(zoned(closed)).length).toBeGreaterThan(0);
    });

    it('the schedule as stored: each window set, in the zone of the viewer; none set says each step waits for an officer', async () => {
        const opens = inFuture(DAY);
        const closes = inFuture(3 * DAY);
        const a = await page(rec({ status: 'Draft', candidacyStart: opens, votingEnd: closes }));
        const schedule = screen.getByTestId('election-schedule');
        expect(schedule).toHaveTextContent(`Candidacy opens${zoned(opens)}`);
        expect(schedule).toHaveTextContent(`Voting closes${zoned(closes)}`);
        expect(schedule).not.toHaveTextContent('Nominations close');
        a.unmount();
        await page(rec({ status: 'Draft' }));
        expect(screen.getByTestId('election-schedule')).toHaveTextContent('No times are set. Each step waits for an electoral officer.');
    });

    it('a legacy election with nothing recorded shows no record', async () => {
        await page(rec({ status: 'Concluded' }));
        expect(screen.queryByRole('region', { name: 'Record' })).toBeNull();
    });
});

// -----------------------------------------------------------------------------
describe('the manual step and the schedule in place', () => {
    it('Below gov:admin the polls are not closed by hand before their scheduled close (hidden, never greyed); after it they are', async () => {
        h.perms = [OFFICER];
        const a = await page(rec({ votingEnd: inFuture(2 * DAY) }));
        noButton('Close polls');
        a.unmount();
        // No scheduled close: held until the polls have been open the window.
        const b = await page(rec({ votingEnd: null, votingOpenedAt: inFuture(-HOUR) }));
        noButton('Close polls');
        b.unmount();
        await page(rec({ votingEnd: null, votingOpenedAt: inFuture(-(DAY + HOUR)) }));
        expect(button('Close polls')).toBeInTheDocument();
    });

    it('closing the polls early says how early and goes to the server as the advance; the record re-reads, no toast', async () => {
        // An early close is a government administrator's.
        h.perms = [OFFICER, 'gov:admin'];
        await page(rec({ votingEnd: inFuture(2 * DAY + 60_000) }));
        fireEvent.click(button('Close polls'));
        await waitFor(() => expect(h.rpc).toEqual([{ action: 'gov:advance_election', payload: { electionId: 1 } }]));
        expect(h.confirms[0]).toEqual(expect.objectContaining({ title: 'Close the polls now?', message: '2 days early. Your name goes on the record.' }));
        await waitFor(() => expect(h.reads).toHaveLength(2));
        expect(h.toasts).toEqual([]);
    });

    it('closing nominations with no later voting time says voting opens now', async () => {
        h.perms = [OFFICER];
        await page(rec({ status: 'Candidacy', candidacyEnd: inFuture(-HOUR) }));
        fireEvent.click(button('Close nominations'));
        await waitFor(() => expect(h.rpc).toHaveLength(1));
        expect(h.confirms[0].message).toBe('Voting opens now. Your name goes on the record.');
    });

    it('the schedule edits in place: only the windows still ahead are fields; a past time is said in place and never sent; a whole time sends that window alone on leaving the box', async () => {
        h.perms = [OFFICER];
        const closed = inFuture(-DAY);
        await page(rec({ candidacyEnd: closed, votingEnd: inFuture(DAY) }));
        noButton('Edit schedule');
        expect(screen.queryByRole('dialog')).toBeNull();
        const schedule = screen.getByTestId('election-schedule');
        expect(Array.from(schedule.querySelectorAll('label')).map((l) => l.textContent)).toEqual(['Voting closes']);
        // A window already passed stays as the record.
        expect(schedule).toHaveTextContent(`Nominations close${zoned(closed)}`);
        const close = within(schedule).getByLabelText('Voting closes');
        fireEvent.change(close, { target: { value: localIn(-2 * HOUR).local } });
        fireEvent.blur(close);
        expect(await within(schedule).findByText('Pick a future time.')).toBeInTheDocument();
        expect(h.rpc).toEqual([]);
        const later = localIn(3 * DAY);
        fireEvent.change(close, { target: { value: later.local } });
        // Nothing goes while the box is still being typed in.
        expect(h.rpc).toEqual([]);
        fireEvent.blur(close);
        await waitFor(() => expect(h.rpc).toEqual([{ action: 'gov:update_election', payload: { electionId: 1, updates: { votingEnd: later.iso } } }]));
        // The field's own line is the answer, then the record alone re-reads: no toast, no bundle.
        expect(await within(schedule).findByText('Saved just now')).toBeInTheDocument();
        await waitFor(() => expect(h.reads).toEqual(['gov_election&id=1', 'gov_election&id=1']));
        expect(h.toasts).toEqual([]);
        expect(h.refreshes).toBe(0);
    });

    it('Clear sends the window empty at once (that step then waits for a person)', async () => {
        h.perms = [OFFICER];
        await page(rec({ status: 'Draft', candidacyStart: inFuture(DAY), votingEnd: inFuture(3 * DAY) }));
        fireEvent.click(button('Clear voting closes'));
        await waitFor(() => expect(h.rpc).toEqual([{ action: 'gov:update_election', payload: { electionId: 1, updates: { votingEnd: null } } }]));
    });

    it('a box emptied by keyboard keeps Clear drawn and clears the window as it is left', async () => {
        h.perms = [OFFICER];
        await page(rec({ votingEnd: inFuture(DAY) }));
        const close = screen.getByLabelText('Voting closes');
        fireEvent.change(close, { target: { value: '' } });
        expect(button('Clear voting closes')).toBeInTheDocument();
        expect(h.rpc).toEqual([]);
        fireEvent.blur(close);
        await waitFor(() => expect(h.rpc).toEqual([{ action: 'gov:update_election', payload: { electionId: 1, updates: { votingEnd: null } } }]));
    });

    it('a box left half-typed gets the stored time back and sends nothing', async () => {
        h.perms = [OFFICER];
        const end = inFuture(DAY);
        await page(rec({ votingEnd: end }));
        const close = screen.getByLabelText('Voting closes') as HTMLInputElement;
        // A browser reads a datetime box with a segment missing as empty, and bad.
        Object.defineProperty(close, 'validity', { configurable: true, get: () => ({ badInput: true }) });
        fireEvent.change(close, { target: { value: '' } });
        fireEvent.blur(close);
        await waitFor(() => expect(close).toHaveValue(toLocalDatetimeValue(end)));
        await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
        expect(h.rpc).toEqual([]);
    });

    it('a window the server refuses keeps the time typed and says so in its words, with Try again', async () => {
        h.perms = [OFFICER];
        h.failing.set('gov:update_election', 'Only the windows still ahead can be changed.');
        await page(rec({ votingEnd: inFuture(DAY) }));
        const close = screen.getByLabelText('Voting closes');
        const later = localIn(3 * DAY);
        fireEvent.change(close, { target: { value: later.local } });
        fireEvent.keyDown(close, { key: 'Enter' });
        expect(await screen.findByText('Not saved. Only the windows still ahead can be changed.')).toBeInTheDocument();
        expect(close).toHaveValue(later.local);
        h.failing.clear();
        fireEvent.click(button('Try again'));
        await waitFor(() => expect(h.rpc).toHaveLength(2));
        expect(h.rpc[1]).toEqual({ action: 'gov:update_election', payload: { electionId: 1, updates: { votingEnd: later.iso } } });
    });

    it('a runoff with no schedule: only a candidacy-opens time clears it', async () => {
        h.perms = [OFFICER];
        await page(rec({ status: 'Draft', parentElectionId: 9, parent: { id: 9, title: 'Speaker election' }, flagReason: 'runoff_unscheduled' }));
        expect(screen.getByTestId('election-flag')).toHaveTextContent('This runoff has no schedule. Set when candidacy opens, or open it by hand.');
        expect(screen.getByTestId('election-head')).toHaveTextContent('Runoff for Speaker election');
        expect(screen.getByLabelText('Candidacy opens')).toHaveAccessibleDescription('Set a new time to clear the flag.');
        expect(screen.getAllByText('Set a new time to clear the flag.')).toHaveLength(1);
    });

    it('is not offered once the polls have closed, nor to a member', async () => {
        h.perms = [OFFICER];
        const a = await page(counted());
        expect(screen.queryByTestId('election-schedule-edit')).toBeNull();
        a.unmount();
        h.perms = [PARTICIPATE];
        await page(rec({ votingEnd: inFuture(DAY) }));
        expect(screen.queryByTestId('election-schedule-edit')).toBeNull();
        expect(screen.getByTestId('election-schedule').querySelector('input')).toBeNull();
        noButton('Close polls');
        noButton('Cancel election');
        expect(screen.queryByTestId('election-officer')).toBeNull();
    });

    it('with several windows open to change, sends only the one the officer moved', async () => {
        h.perms = [OFFICER];
        // Nominations close has passed (the clock is about to record it): re-sending it would be a past window the server refuses.
        await page(rec({ status: 'Candidacy', candidacyEnd: inFuture(-HOUR), votingStart: inFuture(DAY), votingEnd: inFuture(2 * DAY) }));
        expect(screen.queryByText(/clear the flag/)).toBeNull();
        const later = localIn(4 * DAY);
        const close = screen.getByLabelText('Voting closes');
        fireEvent.change(close, { target: { value: later.local } });
        fireEvent.blur(close);
        await waitFor(() => expect(h.rpc).toEqual([{ action: 'gov:update_election', payload: { electionId: 1, updates: { votingEnd: later.iso } } }]));
        expect(h.toasts).toEqual([]);
    });

    it('on a flagged election, names the window that clears it; each window saves on its own, out of order or not', async () => {
        h.perms = [OFFICER];
        await page(rec({ status: 'Candidacy', candidacyEnd: inFuture(-HOUR), votingStart: inFuture(DAY), votingEnd: inFuture(2 * DAY), flagReason: 'missed' }));
        expect(screen.getAllByText('Set a new time to clear the flag.')).toHaveLength(1);
        expect(screen.getByLabelText('Nominations close')).toHaveAccessibleDescription('Set a new time to clear the flag.');
        const later = localIn(4 * DAY);
        const votingCloses = screen.getByLabelText('Voting closes');
        fireEvent.change(votingCloses, { target: { value: later.local } });
        fireEvent.blur(votingCloses);
        await waitFor(() => expect(h.rpc).toEqual([{ action: 'gov:update_election', payload: { electionId: 1, updates: { votingEnd: later.iso } } }]));
        const close = localIn(12 * HOUR);
        const nominations = screen.getByLabelText('Nominations close');
        fireEvent.change(nominations, { target: { value: close.local } });
        fireEvent.blur(nominations);
        await waitFor(() => expect(h.rpc).toHaveLength(2));
        expect(h.rpc[1]).toEqual({ action: 'gov:update_election', payload: { electionId: 1, updates: { candidacyEnd: close.iso } } });
    });

    it('between nominations closing and voting opening: the step is Open voting, measured against the voting-opens time', async () => {
        h.perms = [OFFICER];
        await page(rec({
            status: 'Candidacy', candidacyEnd: inFuture(-HOUR), votingStart: inFuture(2 * DAY + 60_000), votingEnd: inFuture(4 * DAY),
            nominationsClosedAt: inFuture(-HOUR), actors: { candidacyOpened: null, nominationsClosed: { by: 'clock' }, votingOpened: null, pollsClosed: null, ended: null },
        }));
        noButton('Close nominations');
        fireEvent.click(button('Open voting'));
        await waitFor(() => expect(h.rpc).toEqual([{ action: 'gov:advance_election', payload: { electionId: 1 } }]));
        expect(h.confirms[0]).toEqual(expect.objectContaining({ title: 'Open voting now?', message: '2 days early. Your name goes on the record.' }));
        await waitFor(() => expect(h.reads).toHaveLength(2));
        expect(h.toasts).toEqual([]);
    });

    it('between nominations closing and voting opening: the schedule moves only the voting windows, and the flag names Open voting', async () => {
        h.perms = [OFFICER];
        await page(rec({
            status: 'Candidacy', candidacyEnd: inFuture(-HOUR), votingStart: inFuture(-5 * 60_000), votingEnd: inFuture(DAY),
            nominationsClosedAt: inFuture(-HOUR), flagReason: 'missed',
        }));
        expect(screen.getByTestId('election-flag')).toHaveTextContent('A scheduled step was missed. Open voting or set a new time.');
        const schedule = screen.getByTestId('election-schedule');
        expect(Array.from(schedule.querySelectorAll('label')).map((l) => l.textContent)).toEqual(['Voting opens', 'Voting closes']);
        expect(within(schedule).getAllByText('Set a new time to clear the flag.')).toHaveLength(1);
    });
});

// -----------------------------------------------------------------------------
describe('standing: declare and withdraw for gov:participate during Candidacy', () => {
    it('a member may stand while nominations are open, with an optional statement', async () => {
        h.perms = [PARTICIPATE];
        h.user = { id: 50, name: 'New member' };
        const closes = inFuture(DAY);
        await page(rec({ status: 'Candidacy', candidacyEnd: closes }));
        expect(screen.getByTestId('election-passage')).toHaveTextContent(`Closes ${zoned(closes)} · 2 standing`);
        expect(screen.getByTestId('declare').className).toContain('from-brand-2');
        fireEvent.click(screen.getByTestId('declare'));
        fireEvent.change(within(dialog()).getByRole('textbox', { name: /Your statement/ }), { target: { value: '  Receipts for everything.  ' } });
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Stand' }));
        await waitFor(() => expect(h.rpc).toEqual([{ action: 'gov:declare_candidacy', payload: { electionId: 1, statement: 'Receipts for everything.' } }]));
    });

    it('a statement typed, Esc asks the discard question first; discarded, the dialog opens empty next time', async () => {
        h.perms = [PARTICIPATE];
        h.user = { id: 50, name: 'New member' };
        await page(rec({ status: 'Candidacy', candidacyEnd: inFuture(DAY) }));
        const cancel = async () => { await act(async () => { fireEvent(dialog(), new Event('cancel', { cancelable: true })); }); };
        fireEvent.click(screen.getByTestId('declare'));
        await cancel();
        expect(h.confirms).toEqual([]);
        expect(screen.queryByRole('dialog')).toBeNull();
        fireEvent.click(screen.getByTestId('declare'));
        fireEvent.change(within(dialog()).getByRole('textbox', { name: /Your statement/ }), { target: { value: 'Receipts.' } });
        await cancel();
        expect(h.confirms).toEqual([expect.objectContaining({ title: 'Discard your changes?' })]);
        expect(screen.queryByRole('dialog')).toBeNull();
        fireEvent.click(screen.getByTestId('declare'));
        expect(within(dialog()).getByRole('textbox', { name: /Your statement/ })).toHaveValue('');
    });

    it('an electoral officer may stand too, but quietly: the rail\'s Close nominations is the one filled button', async () => {
        h.perms = [PARTICIPATE, OFFICER];
        h.user = { id: 50, name: 'New officer' };
        await page(rec({ status: 'Candidacy', candidacyEnd: inFuture(DAY) }));
        expect(screen.getByTestId('declare').className).not.toContain('from-brand-2');
        expect(button('Close nominations').className).toContain('from-brand-2');
    });

    it('not into a runoff, not after nominations closed, not without gov:participate; a standing member may withdraw', async () => {
        h.user = { id: 50, name: 'New member' };
        h.perms = [];
        const a = await page(rec({ status: 'Candidacy', candidacyEnd: inFuture(DAY) }));
        expect(screen.queryByTestId('declare')).toBeNull();
        a.unmount();
        h.perms = [PARTICIPATE];
        for (const over of [{ parentElectionId: 9 }, { candidacyEnd: inFuture(-60_000) }, { nominationsClosedAt: inFuture(-60_000), candidacyEnd: inFuture(DAY) }]) {
            const b = await page(rec({ status: 'Candidacy', ...over }));
            expect(screen.queryByTestId('declare'), JSON.stringify(over)).toBeNull();
            b.unmount();
        }
        h.user = { id: 7, name: 'Cdr Vale' };
        await page(rec({ status: 'Candidacy', candidacyEnd: inFuture(DAY) }));
        expect(screen.queryByTestId('declare')).toBeNull();
        fireEvent.click(screen.getByTestId('withdraw'));
        await waitFor(() => expect(h.rpc).toEqual([{ action: 'gov:withdraw_candidacy', payload: { electionId: 1 } }]));
    });
});


// =============================================================================
// Your own candidacy paints, then settles; a stage held to its read moves once.
// =============================================================================
describe('your candidacy paints, then settles', () => {
    const held = () => { let yes: (v?: unknown) => void = () => undefined; const p = new Promise<unknown>((a) => { yes = a; }); return { p, yes }; };
    const mine = cand(13, 5, 'Officer Ada');
    const standing = () => rec({ status: 'Candidacy' }, { candidates: { state: 'ok', data: [VALE, mine] } });

    beforeEach(() => { h.perms = [PARTICIPATE]; });

    it('Withdraw: your line says Withdrawn at once and neither act is offered until a read shows it; who stands is the read\'s', async () => {
        await page(standing());
        const gate = held();
        h.answer = () => gate.p;
        await act(async () => { fireEvent.click(screen.getByTestId('withdraw')); });
        expect(h.rpc.map((r) => r.action)).toEqual(['gov:withdraw_candidacy']);
        expect(screen.getByTestId('candidacy-withdrawn')).toBeInTheDocument();
        expect(screen.queryByTestId('withdraw')).toBeNull();
        expect(screen.queryByTestId('declare')).toBeNull();
        expect(screen.getAllByTestId('candidate')).toHaveLength(2);
        expect(screen.getByText('On the ballot · 2')).toBeInTheDocument();
        await act(async () => { gate.yes(structuredClone(rec({ status: 'Candidacy' }, { candidates: { state: 'ok', data: [VALE] } }))); });
        await waitFor(() => expect(screen.getAllByTestId('candidate')).toHaveLength(1));
        expect(screen.queryByTestId('candidacy-withdrawn')).toBeNull();
        expect(screen.getByTestId('declare')).toBeInTheDocument();
    });

    it('the next step waits for the officer\'s own withdrawal: nominations never close over one the server has not taken', async () => {
        h.perms = [PARTICIPATE, OFFICER];
        await page(standing());
        const gate = held(); const read = held();
        h.gate = gate.p;
        await act(async () => { fireEvent.click(screen.getByTestId('withdraw')); });
        await act(async () => { fireEvent.click(button('Close nominations')); });
        expect(h.rpc.map((r) => r.action)).toEqual(['gov:withdraw_candidacy']);
        expect(button('Close nominations')).toBeDisabled();
        h.answer = () => read.p;
        await act(async () => { gate.yes(); });
        expect(button('Close nominations')).toBeDisabled();
        await act(async () => { read.yes(structuredClone(rec({ status: 'Candidacy' }, { candidates: { state: 'ok', data: [VALE] } }))); });
        expect(button('Close nominations')).toBeEnabled();
        expect(h.rpc).toHaveLength(1);
    });

    it('a refused withdrawal gives the act back with the server\'s words', async () => {
        h.failing.set('gov:withdraw_candidacy', 'Nominations have closed.');
        await page(standing());
        await act(async () => { fireEvent.click(screen.getByTestId('withdraw')); });
        expect(screen.getByTestId('withdraw')).toBeInTheDocument();
        expect(screen.queryByTestId('candidacy-withdrawn')).toBeNull();
        expect(h.toasts).toContain('Nothing changed');
        h.failing.clear();
    });

    it('Stand: the dialog closes at the answer and Stand in it is not offered again while the read is out', async () => {
        await page(rec({ status: 'Candidacy' }));
        fireEvent.click(screen.getByTestId('declare'));
        h.answer = () => new Promise(() => undefined);
        await act(async () => { submitDialog(); });
        expect(h.rpc.map((r) => r.action)).toEqual(['gov:declare_candidacy']);
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.queryByTestId('declare')).toBeNull();
        h.answer = null;
    });
});
