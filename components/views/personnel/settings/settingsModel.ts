import { formatUserDateTime, type DateFormatPreset } from '../../../../lib/time';
import type { RolesAdminStanding } from '../../../../lib/deleteSelfCheck';
import { phraseMatches } from '../../../shared/ui/surface/typedPhrase';

/**
 * The Settings tab's pure half. Everything here is decided without React so the per-card save,
 * the typed confirm and the refusal words are tested as values.
 */

/** The three saved values the "Your details" card edits, as the server holds them. */
export interface SavedDetails {
    displayName: string | null | undefined;
    timezone: string | null | undefined;
    dateFormat: DateFormatPreset | null | undefined;
}

export const DEFAULT_DATE_FORMAT: DateFormatPreset = 'compact_12h';

/** The display name the server would store for this draft: trimmed, and blank means "use Discord". */
export function displayNameToSave(draft: string): string | null {
    const trimmed = draft.trim();
    return trimmed.length > 0 ? trimmed : null;
}

/**
 * The timezone to store. A member who never chose one follows their browser; picking the zone the
 * browser already reports keeps that (null), so the app keeps following the browser when they move.
 */
export function timezoneToSave(saved: SavedDetails, draft: string, browserTz: string): string | null {
    return draft === browserTz && !saved.timezone ? null : draft;
}

/** The date format to store. The default stays unset (null) until the member picks another. */
export function dateFormatToSave(saved: SavedDetails, draft: DateFormatPreset): DateFormatPreset | null {
    return draft === DEFAULT_DATE_FORMAT && !saved.dateFormat ? null : draft;
}

/**
 * A date-format option's label: the format itself, now, in the zone being chosen. Intl throws a
 * RangeError on a zone it does not know (an old saved value), and one bad option label must not
 * take the whole page down, so that zone falls back to the browser's for the preview.
 */
export function formatPreview(iso: string, timezone: string, dateFormat: DateFormatPreset): string {
    try {
        return formatUserDateTime(iso, { timezone, dateFormat });
    } catch {
        return formatUserDateTime(iso, { dateFormat });
    }
}

/** The server's own sentence for a refusal (its JSON `message`, without the transport's ref), else `fallback`. */
export function serverSentence(e: unknown, fallback: string): string {
    const err = (e && typeof e === 'object' ? e : {}) as { body?: { message?: unknown } };
    const body = err.body?.message;
    if (typeof body === 'string' && body.trim()) return body.trim();
    if (e instanceof Error && e.message.trim()) return e.message.trim();
    return fallback;
}

// ── Delete ────────────────────────────────────────────────────────────────────────────────────

/** The word the member types. Exact: what they see in the field is what is compared. */
export const DELETE_WORD = 'DELETE';

/** The kit's typed-phrase rule (`trim`), the one the dialog's field arms on. */
export function deleteConfirmed(typed: string): boolean {
    return phraseMatches(typed, DELETE_WORD, 'trim');
}

export interface Refusal { title: string; detail: string }

/**
 * A delete that failed. The server never refuses a member's own delete (the last person who can manage
 * roles may leave too), so every failure reads the same.
 */
export function deleteRefusal(_e: unknown): Refusal {
    return { title: 'Your account wasn’t deleted.', detail: 'Try again.' };
}

/** Whose words the delete dialog reads: a member's, a Client's (by the Client ROLE ID), or, on the wall, nobody loaded. */
export type DeleteTier = 'member' | 'client' | 'unknown';

/**
 * What deleting does, in the reader's words. Clients hold no rank, no roster place and no profile. The RSI
 * handle goes too; a returning member adds it again. A return is a CLIENT: the records come back, nothing the
 * org granted does. The wall has no member loaded ('unknown'), so it reads what holds for anyone.
 * `bannedFrom` adds the one fact deleting does not change: the ban stays, met again on the next sign-in, an
 * appeal used stays used.
 */
export function deleteWords(tier: DeleteTier, bannedFrom: string | null = null): readonly string[] {
    const ban = bannedFrom
        ? [`This does not lift your ban from ${bannedFrom}. The ban stays with your Discord account: if you sign in again you meet the same notice, and an appeal you have used stays used.`]
        : [];
    if (tier === 'client') {
        return [
            'Your name, RSI handle and picture are removed.',
            'The org keeps its records of your requests.',
            ...ban,
            'If you sign in again, your account comes back with its records. Your RSI handle starts empty.',
        ];
    }
    if (tier === 'unknown') {
        return [
            'Your name, RSI handle, picture and profile are removed.',
            'The org keeps its records of what you did.',
            ...ban,
            'If you sign in again, you come back as a client with your records. Nothing the org gave you comes back, and your RSI handle starts empty.',
        ];
    }
    return [
        'Your name, RSI handle, picture and profile are removed and you leave every roster.',
        'The org keeps its records of what you did.',
        ...ban,
        'If you sign in again, you come back as a client with your records. Your rank, unit, positions and clearance do not come back, and your profile and RSI handle start empty.',
    ];
}

/**
 * The dialog's roles warning, shown above the typed field BEFORE the member confirms. 'last': they
 * are the last person who can manage roles. 'unknown': the check could not tell, so the words hedge.
 * 'not_last', or a check never asked (`null`): nothing.
 */
export function rolesAdminWarning(s: RolesAdminStanding | null): Refusal | null {
    if (s === 'last') {
        return {
            title: 'You’re the last person with the Admin role.',
            detail: 'After you leave, nobody can give anyone that access from inside the app. Give it to someone else first.',
        };
    }
    if (s === 'unknown') {
        return {
            title: 'We couldn’t check whether anyone else can manage roles.',
            detail: 'If nobody can after you leave, it cannot be put right from inside the app. Make sure someone else has that access first.',
        };
    }
    return null;
}

/** Where a key is changed: in the settings of the server, which have no page to open. */
export function customerPortalUrl(_loc: { protocol: string; host: string }): string | undefined {
    return undefined;
}

// ── Alerts on this device ─────────────────────────────────────────────────────────────────────

export type AlertProblem = 'unsupported' | 'blocked' | 'failed';

export const ALERT_PROBLEM_WORDS: Readonly<Record<AlertProblem, string>> = {
    unsupported: 'This browser can’t receive alerts.',
    blocked: 'Alerts are blocked in this browser’s settings.',
    failed: 'This device couldn’t be set up. Try again.',
};

/** "Firefox on Windows" from a user-agent string, or null when either half is unknown (one copy: lib/pushDevice.ts). */
export { deviceLabel } from '../../../../lib/pushDevice';

// ── Discord roles (the Client's card; members pull from their record) ───────────────────────

export type RoleSyncOutcome =
    | { kind: 'synced' }
    | { kind: 'cooldown'; minutes: number }
    | { kind: 'cap' }
    | { kind: 'not_in_server' };

/**
 * `user:sync_roles` answers in strings (lib/db/users.ts syncUserRoles): `SYNC_COOLDOWN:<min>`,
 * `SYNC_CAP_EXCEEDED`, `User not in Discord server`, or anything else once the sync ran.
 */
export function roleSyncOutcome(result: unknown): RoleSyncOutcome {
    if (typeof result === 'string') {
        if (result.startsWith('SYNC_COOLDOWN:')) {
            const minutes = Number.parseInt(result.slice('SYNC_COOLDOWN:'.length), 10);
            return { kind: 'cooldown', minutes: Number.isFinite(minutes) && minutes > 0 ? minutes : 1 };
        }
        if (result === 'SYNC_CAP_EXCEEDED') return { kind: 'cap' };
        if (result === 'User not in Discord server') return { kind: 'not_in_server' };
    }
    return { kind: 'synced' };
}

/** "59m 12s" / "40s" for the pull-again line. */
export function cooldownWords(seconds: number): string {
    const s = Math.max(0, Math.floor(seconds));
    const m = Math.floor(s / 60);
    return m > 0 ? `${m}m ${s % 60}s` : `${s}s`;
}
