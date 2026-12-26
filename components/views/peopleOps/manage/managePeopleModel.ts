import type { User } from '../../../../types';
import type { RosterState } from '../../../../contexts/MembersContext';
import { splitPeople } from '../../admin/console/people/peopleModel';

/**
 * Manage › People (HR Redesign 1l "the roster, not a second roster"): People Ops' one page of people, over the roster the
 * app already holds and the onboarding read People Ops already has. Its filters are the one bar's counted quick row:
 * Members, Clients, Onboarding, No unit. "Inactive 90d" is not built; the roster carries no presence by construction.
 *
 * The split is the console's (`splitPeople`): a Client is whoever sits on the system Client ROLE ID, never a role's name;
 * a departed member is neither (they are listed under Members, marked). A count that cannot be read is null: the roster
 * unread, or an onboarding read that failed or did not come back whole.
 */
export const MANAGE_FILTERS = ['members', 'clients', 'onboarding', 'no-unit'] as const;
export type ManageFilter = typeof MANAGE_FILTERS[number];
export const isManageFilter = (v: unknown): v is ManageFilter => typeof v === 'string' && (MANAGE_FILTERS as readonly string[]).includes(v);

export const MANAGE_FILTER_WORDS: Readonly<Record<ManageFilter, string>> = Object.freeze({
    members: 'Members',
    clients: 'Clients',
    onboarding: 'Onboarding',
    'no-unit': 'No unit',
});

export type ManageCounts = Readonly<Record<ManageFilter, number | null>>;

const NONE: ManageCounts = Object.freeze({ members: null, clients: null, onboarding: null, 'no-unit': null });

/**
 * Each filter's count over the roster: null where it cannot be told (the roster not read whole, still pending or failed,
 * whose empty list is not an empty org; the Client role unread; onboarding unread).
 */
export function manageCounts(
    allUsers: readonly User[], clientRoleId: number | null | undefined, rosterState: RosterState, onboardingIds: ReadonlySet<number> | null,
): ManageCounts {
    if (rosterState !== 'loaded') return NONE;
    const split = splitPeople(allUsers, clientRoleId);
    if (!split) return NONE;
    return {
        members: split.members.length,
        clients: split.clients.length,
        onboarding: onboardingIds ? split.members.filter((u) => onboardingIds.has(u.id)).length : null,
        'no-unit': split.members.filter((u) => !u.unit).length,
    };
}

/** Who a members-side filter keeps. Clients are the register's (by the Client ROLE ID), never this predicate's. */
export function manageKeep(filter: ManageFilter, onboardingIds: ReadonlySet<number> | null): (u: User) => boolean {
    if (filter === 'onboarding') return (u) => onboardingIds?.has(u.id) === true;
    if (filter === 'no-unit') return (u) => !u.unit;
    return () => true;
}

/** The pages most onboarding reads take before the count stops claiming to be whole. */
export const ONBOARDING_READ_PAGES = 10;
export const ONBOARDING_READ_SIZE = 100;

/**
 * The members on an open onboarding track (accepted, started or not), from `people_onboarding` read page by page. Null
 * when a page failed or more pages stand than are read: never a short set presented as the whole.
 */
export async function readOnboardingIds(
    read: (limit: number, after: string | null) => Promise<{ tracks: ReadonlyArray<{ userId: number }>; next: string | null }>,
): Promise<ReadonlySet<number> | null> {
    const ids = new Set<number>();
    let after: string | null = null;
    for (let i = 0; i < ONBOARDING_READ_PAGES; i++) {
        let page: { tracks: ReadonlyArray<{ userId: number }>; next: string | null };
        try {
            page = await read(ONBOARDING_READ_SIZE, after);
        } catch {
            return null;
        }
        for (const t of page.tracks) ids.add(t.userId);
        if (!page.next) return ids;
        after = page.next;
    }
    return null;
}
