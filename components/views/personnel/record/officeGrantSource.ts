/**
 * Where a granted permission comes from: pure rules shared by the member's own record (OfficeGrantsSection) and the
 * Manage tab's line for another member (OfficeGrantsManageBlock).
 *
 * A line is one permission that reaches the member ONLY through an office: its words, every office it comes through, and
 * until when (a seat's recorded term end; open-ended reads "while in office"). Nothing here decides what reaches anybody:
 * the server resolved it (the member's own `officePermissions` / `officeGrantsUntil`, or `member_office_grants`).
 */
import type { MemberOfficeGrantsRead } from '../../../../lib/officeGrantContracts';

export interface GrantSourceLine {
    permission: string;
    /** The catalogue's words, or null (the permission's name is shown instead). */
    label: string | null;
    offices: Array<{ id: number; name: string; until: string | null }>;
}

/** One live seat the member holds, and what its office gives now (`gov_office`'s in-force names and words). */
export interface SeatGrants {
    officeId: number;
    officeName: string;
    termEndsAt: string | null;
    /** What the office gives now, decided on the server; null when it could not be read. */
    inForce: readonly string[] | null;
    labels: Readonly<Record<string, string>>;
}

/**
 * The member's own lines: each of their `officePermissions` with the seats whose office gives it. A permission no seat
 * accounts for (its office could not be read, or a seat changed since the session was resolved) keeps its line, with no
 * office named and the session's own `officeGrantsUntil`: never dropped, never guessed.
 */
export function selfSourceLines(
    officePermissions: readonly string[] | null | undefined,
    officeGrantsUntil: string | null | undefined,
    seats: readonly SeatGrants[],
): Array<GrantSourceLine & { unplaced: boolean; fallbackUntil: string | null }> {
    const out: Array<GrantSourceLine & { unplaced: boolean; fallbackUntil: string | null }> = [];
    for (const permission of officePermissions ?? []) {
        if (typeof permission !== 'string' || permission === '' || out.some((l) => l.permission === permission)) continue;
        const through = seats.filter((s) => s.inForce?.includes(permission));
        const label = seats.map((s) => s.labels[permission]).find((w) => typeof w === 'string' && w.trim() !== '') ?? null;
        out.push({
            permission,
            label,
            offices: through.map((s) => ({ id: s.officeId, name: s.officeName, until: s.termEndsAt })),
            unplaced: through.length === 0,
            fallbackUntil: typeof officeGrantsUntil === 'string' && officeGrantsUntil ? officeGrantsUntil : null,
        });
    }
    return out;
}

/** When a line's grant ends: the latest seat to end decides (it holds while ANY seat that gives it is live); null when one is open-ended. */
export function lineEnds(line: Pick<GrantSourceLine, 'offices'>): string | null {
    let latest: number | null = null;
    for (const o of line.offices) {
        if (o.until === null) return null;
        const t = Date.parse(o.until);
        if (Number.isFinite(t) && (latest === null || t > latest)) latest = t;
    }
    return latest === null ? null : new Date(latest).toISOString();
}

/** `member_office_grants`, landed only in the shape the Manage block draws (anything else is a failed read). */
export function landMemberOfficeGrants(raw: unknown): MemberOfficeGrantsRead | null {
    const r = raw as Partial<MemberOfficeGrantsRead> | null;
    if (!r || typeof r !== 'object' || typeof r.userId !== 'number' || typeof r.grantsEnabled !== 'boolean' || typeof r.governmentOn !== 'boolean') return null;
    if (!Array.isArray(r.grants) || !r.grants.every((g) => g && typeof g.permission === 'string' && Array.isArray(g.offices))) return null;
    return r as MemberOfficeGrantsRead;
}

/** "A", "A and B", "A, B and C". */
export const joinAnd = (words: readonly string[]): string =>
    words.length <= 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;

/** Where a line comes from, in words: "Given by Quartermaster-General until 24 Oct 2026", "Given by Treasurer while you hold it". */
export function givenByWords(offices: readonly string[], untilDay: string | null, openEnded: string): string {
    return `Given by ${offices.length > 0 ? joinAnd(offices) : 'an office'} ${untilDay ? `until ${untilDay}` : openEnded}`;
}
