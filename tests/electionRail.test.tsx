import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { ElectionStatus, ElectionType, type GovernmentElection } from '../types';

// =============================================================================
// The needs-you rail's "Cast your vote" (hooks/useActionRequired.ts)
// =============================================================================
// The rail asks a member for a ballot only in an election that takes one: Voting (never a Runoff
// parent, which is decided — its runoff is its own election), before the stored close, to a
// member who holds gov:participate, and only when the SERVER says they have not voted. hasVoted is
// computed for the viewer on the server now, so the rail trusts it as given: an answer the server
// did not give asks nothing. Driven through the real hook with its contexts faked.

const h = vi.hoisted(() => ({
    perms: [] as string[],
    elections: [] as unknown[],
    enabled: true,
    notifications: [] as unknown[],
}));

vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ hydratedServiceRequests: [], orgMeta: { features: {} }, rpcAction: async () => [] }),
}));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrApplicants: [] }) }));
vi.mock('../contexts/IntelContext', () => ({ useIntel: () => ({ activeBulletins: [] }) }));
vi.mock('../contexts/GovernmentContext', () => ({
    useGovernment: () => ({ governmentElections: h.elections, governmentsFeatureConfig: { enabled: h.enabled } }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, role: 'Member' }, hasPermission: (p: string) => h.perms.includes(p) }),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ setActiveView: () => {}, viewRequestDetails: () => {}, setSelectedBulletin: () => {} }),
}));
vi.mock('../contexts/PersistentNotificationsContext', () => ({
    usePersistentNotifications: () => ({
        notifications: h.notifications, unreadCount: 0, openActionCount: null, loaded: true,
        markRead: async () => {}, deleteNotification: async () => {},
    }),
}));
vi.mock('../hooks/useOpenNotificationLink', () => ({ useOpenNotificationLink: () => () => {} }));

const { useActionRequired, awaitingYourVote, owedElectionsOf, useHandOwedVotes } = await import('../hooks/useActionRequired');
const { ActionRequiredProvider } = await import('../contexts/ActionRequiredProvider');

const HOUR = 3_600_000;
const NOW = Date.now();
const at = (ms: number) => new Date(NOW + ms).toISOString();

const election = (id: number, over: Partial<GovernmentElection> = {}): GovernmentElection => ({
    id, organizationId: 'org-1', positionId: 3, title: `Election ${id}`, electionType: ElectionType.SimpleMajority,
    status: ElectionStatus.Voting, minCandidates: 2, maxWinners: 1, allowRunoff: false, runoffTopN: 2,
    isByElection: false, createdById: 1, createdAt: at(-HOUR), updatedAt: at(-HOUR),
    votingEnd: at(24 * HOUR), hasVoted: false,
    ...over,
});

const castYourVote = () => {
    const { result } = renderHook(() => useActionRequired(), { wrapper: ActionRequiredProvider });
    return result.current.needsYou.filter(i => i.title === 'Cast your vote').map(i => i.detail);
};

beforeEach(() => {
    h.perms = ['gov:view', 'gov:participate'];
    h.enabled = true;
    h.elections = [];
    h.notifications = [];
});

describe('Cast your vote', () => {
    it('asks for a ballot the server says the member still owes', () => {
        h.elections = [election(1)];
        expect(castYourVote()).toEqual(['Election 1']);
    });

    it('never offers a Runoff parent', () => {
        h.elections = [election(1, { status: ElectionStatus.Runoff })];
        expect(castYourVote()).toEqual([]);
    });

    it('trusts hasVoted: voted asks nothing, and an answer the server did not give asks nothing', () => {
        h.elections = [election(1, { hasVoted: true }), election(2, { hasVoted: undefined })];
        expect(castYourVote()).toEqual([]);
    });

    it('drops an election past its stored close, before the clock records it', () => {
        h.elections = [election(1, { votingEnd: at(-60_000) }), election(2, { votingEnd: undefined })];
        expect(castYourVote()).toEqual(['Election 2']);
    });

    it('asks nobody who cannot vote', () => {
        h.elections = [election(1)];
        h.perms = ['gov:view'];
        expect(castYourVote()).toEqual([]);
    });

    it('asks nothing while Government is off', () => {
        h.elections = [election(1)];
        h.enabled = false;
        expect(castYourVote()).toEqual([]);
    });

    it('the filter itself takes only Voting and only an explicit false', () => {
        const rows = [
            election(1),
            election(2, { status: ElectionStatus.Counting }),
            election(3, { status: ElectionStatus.Candidacy }),
            election(4, { hasVoted: true }),
        ];
        expect(awaitingYourVote(rows, NOW).map(e => e.id)).toEqual([1]);
    });
});

// An open vote is owed work on the spine (an action row per voter, subject election:<id>). The computed item stays ONLY
// as the fallback where no open action row has the same subject (an election opened before the deploy, an audience past
// the spine's cap), so a member owed one vote sees it once, and the badge counts it once.
describe('Cast your vote, beside the owed row', () => {
    const row = (id: number, sourceId: string, over: Record<string, unknown> = {}) => ({
        id, type: 'election_voting_open', title: 'Voting is open', body: 'Cast your vote in an election.', link: null, metadata: {},
        readAt: null, createdAt: at(-HOUR), kind: 'action', category: 'work', source: 'government', sourceId,
        resolvedAt: null, resolvedBy: null, voice: null, recipients: 3, ...over,
    });

    it('an open action row about the election replaces the computed item: one item, counted once', () => {
        h.elections = [election(1), election(2)];
        h.notifications = [row(900, 'election:1')];
        const { result } = renderHook(() => useActionRequired(), { wrapper: ActionRequiredProvider });
        expect(result.current.needsYou.filter((i) => i.title === 'Cast your vote').map((i) => i.detail)).toEqual(['Election 2']);
        expect(result.current.needsYou.filter((i) => i.title === 'Voting is open')).toHaveLength(1);
        expect(result.current.openActionCount).toBe(2);
    });

    it('a RESOLVED row, another subject or another module never hides the fallback', () => {
        h.elections = [election(1)];
        h.notifications = [
            row(901, 'election:1', { resolvedAt: at(-60_000) }),
            row(902, 'election:12'),
            row(903, 'election:1', { source: 'hr' }),
        ];
        expect(castYourVote()).toEqual(['Election 1']);
    });

    it('an officer\'s open flag or certify row on the same election is other work: their own vote still shows', () => {
        h.elections = [election(1)];
        h.notifications = [
            row(904, 'election:1', { type: 'election_flag', title: 'An election needs a look' }),
            row(905, 'election:1', { type: 'election_certify', title: 'A result is ready to certify' }),
        ];
        expect(castYourVote()).toEqual(['Election 1']);
    });
});

// Home no longer reads the Government bundle as it opens. Its strip hands the member's own owed votes (`gov_citizen`'s
// needsMe, read for them on the server) up to the provider, and the fallback asks those while the bundle the provider
// holds is the one it held when they were handed; a newer bundle (or none handed) is asked as before.
describe('Cast your vote, from the owed votes the home strip hands up', () => {
    const vote = (id: number, over: Record<string, unknown> = {}) => ({ kind: 'election' as const, id, title: `Seat ${id}`, closesAt: at(HOUR), openedAt: at(-2 * HOUR), ...over });

    it('owedElectionsOf: the handed votes over the same bundle (elections only, still open); a newer bundle is read itself', () => {
        const bundle = [election(1)];
        const handed = { votes: [vote(7), vote(8, { closesAt: at(-HOUR) }), vote(9, { kind: 'bill' }), vote(10, { closesAt: null })], over: bundle };
        expect(owedElectionsOf(handed, bundle, NOW)).toEqual([
            { id: 7, title: 'Seat 7', openedAt: at(-2 * HOUR) },
            { id: 10, title: 'Seat 10', openedAt: at(-2 * HOUR) },
        ]);
        const newer = [election(1)];
        expect(owedElectionsOf(handed, newer, NOW)).toEqual([{ id: 1, title: 'Election 1', openedAt: null }]);
        expect(owedElectionsOf(null, bundle, NOW).map((e) => e.id)).toEqual([1]);
    });

    it('through the provider: the strip\'s hand replaces the bundle\'s guess, and null hands it back', () => {
        h.perms = ['gov:view', 'gov:participate'];
        const bundle: unknown[] = [];
        h.elections = bundle;
        const { result } = renderHook(() => ({ feed: useActionRequired(), hand: useHandOwedVotes() }), { wrapper: ActionRequiredProvider });
        expect(result.current.feed.needsYou.filter((i) => i.title === 'Cast your vote')).toEqual([]);
        act(() => { result.current.hand?.([vote(7)]); });
        const items = result.current.feed.needsYou.filter((i) => i.title === 'Cast your vote');
        expect(items.map((i) => i.detail)).toEqual(['Seat 7']);
        act(() => { result.current.hand?.(null); });
        expect(result.current.feed.needsYou.filter((i) => i.title === 'Cast your vote')).toEqual([]);
    });
});
