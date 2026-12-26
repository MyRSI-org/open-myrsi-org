import type { OwedItem } from '../../hooks/useActionRequired';
import { INTEL_REVIEW_TITLES } from '../../lib/notificationSpine';

/**
 * The Intelligence directions: the bell's Intelligence rows. Reports waiting for review arrive as one owed row each, four
 * identical rows for four reports; the bell draws them as ONE row ("4 reports wait for your review") that opens the review
 * queue, while the owed count stays the notices' (a fold carries every notice id, so `noticesIn` counts four). Read from the
 * rows the bell already holds; nothing is read for it. A single report keeps its own row. The Needs-you page is not folded
 * here: it lists each owed row.
 */
export const INTEL_REVIEW_TYPE = 'intel_report_filed';

const stamp = (iso: string): number => {
    const t = Date.parse(iso);
    return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t;
};

const counted = (n: number, one: string, many: string): string => (n === 1 ? `1 ${one}` : `${n.toLocaleString('en-GB')} ${many}`);

/** Reports and encounters named apart ("2 reports and 1 encounter wait for your review"), never an encounter counted a report. */
export function reviewsWaitWords(reports: number, encounters = 0): string {
    const parts = [
        reports > 0 ? counted(reports, 'report', 'reports') : null,
        encounters > 0 ? counted(encounters, 'encounter', 'encounters') : null,
    ].filter((p): p is string => p !== null);
    return `${parts.join(' and ')} ${reports + encounters === 1 ? 'waits' : 'wait'} for your review`;
}

/** How many others can clear a row; a row that says none (a computed row) is the reader's alone. Holders not counted are never the fewest. */
const othersOf = (i: OwedItem): number => (i.others === null ? Number.POSITIVE_INFINITY : Math.max(0, Math.floor(i.others ?? 0)));

/**
 * Folds the open review rows (the spine's `intel_report_filed` actions) into one row standing where the oldest stood, with every notice id
 * they carry and the oldest's `at` and `open` (it opens the queue, as each of them does). Who else can clear them is the review that the
 * fewest others can clear, so the fold never says a review is the reader's alone while others hold it, nor claims more help than the
 * least-shared review has. The age is the row's own and the header's, never said a third time.
 */
export function foldIntelReviews(items: readonly OwedItem[], markRead?: (ids: number[]) => unknown): OwedItem[] {
    const reviews = items.filter((i) => i.kind === 'action' && i.origin === 'spine' && i.type === INTEL_REVIEW_TYPE);
    if (reviews.length < 2) return [...items];
    const oldest = reviews.reduce((a, b) => (stamp(b.at) < stamp(a.at) ? b : a));
    const fewest = reviews.reduce((a, b) => (othersOf(b) < othersOf(a) ? b : a), oldest);
    const fold: OwedItem = {
        ...oldest,
        key: `intel-reviews-${oldest.key}`,
        title: reviewsWaitWords(
            reviews.filter((r) => r.title !== INTEL_REVIEW_TITLES.encounter).length,
            reviews.filter((r) => r.title === INTEL_REVIEW_TITLES.encounter).length,
        ),
        detail: fewest.detail,
        unread: reviews.some((r) => r.unread),
        notificationIds: reviews.flatMap((r) => r.notificationIds),
        others: fewest.others === null ? null : othersOf(fewest) > 0 ? othersOf(fewest) : undefined,
        // The fold opens the queue every review in it waits in, so each one still unread is read (the oldest by its own open).
        open: () => {
            const rest = reviews.filter((r) => r !== oldest && r.unread).flatMap((r) => r.notificationIds);
            if (rest.length > 0) void markRead?.(rest);
            oldest.open();
        },
    };
    const out: OwedItem[] = [];
    for (const i of items) {
        if (i === oldest) out.push(fold);
        else if (!reviews.includes(i)) out.push(i);
    }
    return out;
}
