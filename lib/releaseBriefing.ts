/**
 * Day one's pure half: what the release briefing says and which rows it draws.
 *
 * The SERVER has already chosen the rows (lib/db/releaseNotices.ts getReleaseBriefing: the audience
 * permission, the Client refusal by role id, the module switches, the join date, owed work first).
 * Nothing here filters a row out or invents one; it only
 *   - words the headline from the count of the viewer's OWN rows (never a count of rows the viewer
 *     cannot see, which would tell a member how the org is set up),
 *   - splits the rows into the five the card draws.
 *   - draws "Also in your notices" only beside the viewer's own OPEN action with the row's subject,
 *   - answers whether this viewer may be shown a briefing at all: never a Client, judged by the
 *     system Client ROLE ID, and never when that id cannot be placed (fail closed — the card comes
 *     back on the next load, because nothing was acknowledged).
 *
 * Plain module (type-only imports from types.ts), safe in both programs.
 */
import type { ReleaseNotice } from '../types.js';
import { isOpenAction } from './notificationSpine.js';
import { BRIEFING_FOLD_TAG, RELEASE_BRIEFING_ITEM_CAP, RELEASE_NOTICE_BODY_MAX } from './releaseNotices.js';

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'] as const;

/** One to ten as words ("four"); anything else as figures ("12"). */
export function numberWord(n: number): string {
    return Number.isInteger(n) && n >= 0 && n < NUMBER_WORDS.length ? NUMBER_WORDS[n] : String(n);
}

const capitalised = (s: string): string => (s === '' ? s : s[0].toUpperCase() + s.slice(1));

/**
 * The headline, counting the viewer's own rows. No name: the home strip above already greets. Past the card's five it
 * names no count (a large figure beside five rows is not credible).
 */
export function briefingLead(count: number): string {
    if (count > RELEASE_BRIEFING_ITEM_CAP) return "Here's what changed for you.";
    return count === 1
        ? "One thing changed that you'll notice."
        : `${capitalised(numberWord(count))} things changed that you'll notice.`;
}

/** The line under the headline. It never counts what the viewer was not shown. */
export const BRIEFING_SUB_LINE = 'Other changes are in the changelog.';

/** The rows past the five, counted in words. */
export function briefingMoreLine(more: number): string {
    return `And ${numberWord(more)} more.`;
}

/** An acknowledgement that did not save. The card stays hidden for this load and comes back on the next. */
export const BRIEFING_ACK_FAILED = "Couldn't save that. You'll see this again next time.";

/** The kit's sentence beside a row whose owed work is still in the viewer's notices. */
export const BRIEFING_ALSO_IN_NOTICES = 'Also in your notices until somebody deals with it.';

/** The link words a row gets when it was written without its own. */
export const BRIEFING_DEFAULT_LINK_LABEL = 'Have a look →';

/** A spine subject as one string. A source never holds a colon (lib/notificationSpine.ts SOURCE_RE). */
export const subjectKey = (source: string, sourceId: string): string => `${source}:${sourceId}`;

/** The subjects of the viewer's own OPEN actions: kind `action`, not resolved, with a subject. */
export function openActionSubjects(
    rows: ReadonlyArray<{ kind: 'fyi' | 'action'; resolvedAt: string | null; source: string | null; sourceId: string | null }>,
): ReadonlySet<string> {
    const out = new Set<string>();
    for (const r of rows) {
        if (isOpenAction(r) && typeof r.source === 'string' && typeof r.sourceId === 'string') out.add(subjectKey(r.source, r.sourceId));
    }
    return out;
}

export interface BriefingRow {
    notice: ReleaseNotice;
    /** The viewer's own open action with this row's subject is in their notices (types.ts ReleaseNotice.owed). */
    alsoInNotices: boolean;
}

/** A row the card can draw at all. The server sends nothing else; this is the belt, never a filter of meaning. */
const drawable = (n: unknown): n is ReleaseNotice => {
    if (n === null || typeof n !== 'object') return false;
    const r = n as Partial<ReleaseNotice>;
    return typeof r.id === 'string' && typeof r.module === 'string' && typeof r.title === 'string' && typeof r.body === 'string';
};

/** The title of the one row the card draws for the rows past its fifth. */
export const BRIEFING_FOLD_TITLE = 'More that changed for you';
/**
 * Where the fold row opens: the changelog's "What changed for you", every row drawn (the row's link holds that landing,
 * lib/help/landing.ts landWhatChangedWhole; the list opened any other way draws its first five). Opening it acknowledges nothing.
 */
export const BRIEFING_FOLD_LINK = 'changelog';
export const BRIEFING_FOLD_LINK_LABEL = 'See all →';
const BRIEFING_FOLD_ID_PREFIX = 'fold:';

/** The card's fold row (never a notice the server wrote: those ids are uuids). */
export const isBriefingFold = (n: Pick<ReleaseNotice, 'id' | 'link'>): boolean =>
    n.id.startsWith(BRIEFING_FOLD_ID_PREFIX) && n.link === BRIEFING_FOLD_LINK;

const asSentence = (title: string): string => (/[.!?]$/.test(title.trim()) ? title.trim() : `${title.trim()}.`);

/**
 * The card's five (the cap stays five, and a notice that falls past it is never seen). With more rows than the card draws,
 * the first `cap - 1` stay as they are and the news after them is drawn as ONE row: their titles in order (a body past
 * RELEASE_NOTICE_BODY_MAX names the rest as a count), under their tag when they share one, else the release's own, opening
 * the changelog's list. Judged per viewer at read, on the rows the server chose for them, so a role holding many audiences
 * loses nothing off the card. Owed work never folds: it comes first, and only a viewer owed more than `cap - 1` has any of
 * it counted in "And N more." instead.
 */
function foldPastCap(all: readonly BriefingRow[], cap: number): { shown: BriefingRow[]; more: number } {
    if (all.length <= cap) return { shown: [...all], more: 0 };
    const head = all.slice(0, Math.max(0, cap - 1));
    const rest = all.slice(head.length);
    const news = rest.filter((r) => r.notice.owed !== true);
    if (cap < 2 || news.length < 2) {
        const shown = all.slice(0, Math.max(0, cap));
        return { shown, more: all.length - shown.length };
    }
    const sentences = news.map((r) => asSentence(r.notice.title));
    let body = sentences.join(' ');
    for (let named = sentences.length - 1; body.length > RELEASE_NOTICE_BODY_MAX && named > 0; named--) {
        body = `${sentences.slice(0, named).join(' ')} ${briefingMoreLine(sentences.length - named)}`;
    }
    const tags = new Set(news.map((r) => r.notice.module));
    const first = news[0].notice;
    const fold: ReleaseNotice = {
        id: `${BRIEFING_FOLD_ID_PREFIX}${first.id}`,
        module: tags.size === 1 ? first.module : BRIEFING_FOLD_TAG,
        title: BRIEFING_FOLD_TITLE,
        body,
        link: BRIEFING_FOLD_LINK,
        linkLabel: BRIEFING_FOLD_LINK_LABEL,
        owed: false,
        subject: null,
        writtenAt: first.writtenAt,
    };
    return { shown: [...head, { notice: fold, alsoInNotices: false }], more: rest.length - news.length };
}

/**
 * The briefing as the card draws it: every row in the server's order with its "also in your notices"
 * answer (`all`, what the changelog's list draws), the `cap` rows the card draws (past the cap, the
 * fold above), and how many more are not on it. `alsoInNotices` needs BOTH halves: the row was
 * written as owed work, and the viewer holds an open action with the same subject right now.
 */
export function briefingRows(
    notices: readonly unknown[],
    openSubjects: ReadonlySet<string>,
    cap: number = RELEASE_BRIEFING_ITEM_CAP,
): { all: BriefingRow[]; shown: BriefingRow[]; more: number } {
    const all = notices.filter(drawable).map((notice) => ({
        notice,
        alsoInNotices: notice.owed === true && notice.subject !== null && typeof notice.subject === 'object'
            && openSubjects.has(subjectKey(notice.subject.source, notice.subject.sourceId)),
    }));
    return { all, ...foldPastCap(all, cap) };
}

/**
 * May this viewer be shown a release briefing (the home card, the changelog's list, the release band's
 * link)? Never a Client: the system Client ROLE ID decides, never a role name or the derived tier.
 * When the Client role cannot be placed (no `clientRoleId` on the boot, no role on the viewer) the
 * answer is no: nothing is shown, so nothing is acknowledged, and it returns next load.
 */
export function briefingViewerAllowed(
    viewer: { roleId?: number | null } | null | undefined,
    clientRoleId: number | null | undefined,
): boolean {
    if (!viewer || typeof clientRoleId !== 'number') return false;
    if (typeof viewer.roleId !== 'number') return false;
    return viewer.roleId !== clientRoleId;
}
