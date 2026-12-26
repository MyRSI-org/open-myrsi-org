/**
 * The review is not skippable for a member's first three pictures. Counted in this browser, per org and member, after a
 * picture is sent. Fail closed: storage that cannot be read (a private window, blocked site data) means the review is
 * required again, never that it is skipped.
 */
export const REVIEW_REQUIRED_FOR = 3;

const keyOf = (orgId: string | number, userId: number) => `myrsi.frameReviews.v1.${orgId}.${userId}`;

/** Pictures this member has sent from this browser; null when it cannot tell. */
export function picturesSent(orgId: string | number | null | undefined, userId: number | null | undefined): number | null {
    if (orgId == null || userId == null) return null;
    try {
        const raw = window.localStorage.getItem(keyOf(orgId, userId));
        if (raw === null) return 0;
        const n = Number(raw);
        return Number.isInteger(n) && n >= 0 ? n : null;
    } catch {
        return null;
    }
}

export function reviewRequired(orgId: string | number | null | undefined, userId: number | null | undefined): boolean {
    const n = picturesSent(orgId, userId);
    return n === null || n < REVIEW_REQUIRED_FOR;
}

export function notePictureSent(orgId: string | number | null | undefined, userId: number | null | undefined): void {
    if (orgId == null || userId == null) return;
    const n = picturesSent(orgId, userId);
    if (n === null) return;
    try {
        window.localStorage.setItem(keyOf(orgId, userId), String(n + 1));
    } catch { /* nothing kept: the next one asks again */ }
}
