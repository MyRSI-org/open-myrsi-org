/**
 * The member chip's data.
 *
 * An allowlist rebuilt literally, key by key and level by level, so a field the chip may not show
 * cannot reach it even when the source object carries it; never reputation, notes, discordId, the
 * derived role tier, permissions, clearance or conduct. The chip component takes MemberChipData,
 * never a User. Pure; both tsconfigs.
 */
import type { MemberChipData, User } from '../types.js';
import { isoDay } from './memberProfile.js';
import type { FormerMemberLabel } from './peopleOpsContract.js';

/** What the chip may be built from: a roster User, or any embed that carries the same keys. */
export type ChipSource = Pick<User, 'id' | 'name'> & {
    avatarUrl?: string | null;
    callsign?: string | null;
    rank?: { name?: string | null; iconUrl?: string | null } | null;
    unit?: { id?: number; name?: string | null } | null;
    position?: { name?: string | null } | null;
    tenureStartDate?: string | null;
    createdAt?: string | null;
    awayUntil?: string | null;
};

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);

export function toChipData(user: ChipSource): MemberChipData {
    const rankName = text(user.rank?.name);
    const unitName = text(user.unit?.name);
    const unitId = user.unit?.id;
    const positionName = text(user.position?.name);
    // The last day of the spell running today, only when the source carries one (a day, nothing else).
    const awayUntil = isoDay(user.awayUntil);
    const chip: MemberChipData = {
        id: user.id,
        name: user.name,
        avatarUrl: text(user.avatarUrl),
        callsign: text(user.callsign),
        rank: rankName !== null ? { name: rankName, iconUrl: text(user.rank?.iconUrl) } : null,
        unit: unitName !== null && typeof unitId === 'number' ? { id: unitId, name: unitName } : null,
        position: positionName !== null ? { name: positionName } : null,
        // The admin's tenure override when set, else the day they joined. Shown, never ranked.
        tenureSince: text(user.tenureStartDate) ?? text(user.createdAt),
    };
    if (awayUntil !== null) chip.awayUntil = awayUntil;
    return chip;
}

/**
 * A deleted account's stable handle: "Former member 4821", the org's own number for them, never a blank and never "Deleted
 * User". Null for anything that is not that number (a positive whole number).
 */
export function formerMemberWords(no: unknown): string | null {
    return typeof no === 'number' && Number.isSafeInteger(no) && no > 0 ? `Former member ${no}` : null;
}

/** The label with no number to show (a member of another org, or no number yet): never a blank, never an id. */
export const FORMER_MEMBER_UNNUMBERED = 'Former member';

/**
 * What a deleted account is called in `org`: "Former member <n>", n the org's own `former_member_no` (assigned once by
 * deleteUser, so the label is stable). Per org: a member of another org is never given this org's number. Never `users.id`:
 * without a number it is the bare words.
 */
export const formerMemberLabel: FormerMemberLabel = (org, member) =>
    (org && member.organizationId === org ? formerMemberWords(member.formerMemberNo) : null) ?? FORMER_MEMBER_UNNUMBERED;

const DAY_MS = 86_400_000;

/**
 * How long since `since`, in the chip's words: "{n} days" under a month, "{n} months" under a year,
 * "{y}y {m}m" after ("5y 2m"). Calendar months, in UTC. A missing or unreadable date is null; a date
 * after `now` reads as "0 days".
 */
export function tenureWords(since: string | null | undefined, now: Date | number): string | null {
    if (typeof since !== 'string' || since.trim() === '') return null;
    const from = new Date(since);
    const to = now instanceof Date ? now : new Date(now);
    const a = from.getTime();
    const b = to.getTime();
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    if (b <= a) return '0 days';

    let months = (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + (to.getUTCMonth() - from.getUTCMonth());
    if (to.getUTCDate() < from.getUTCDate()) months -= 1;

    if (months < 1) {
        const days = Math.floor((b - a) / DAY_MS);
        return `${days} ${days === 1 ? 'day' : 'days'}`;
    }
    if (months < 12) return `${months} ${months === 1 ? 'month' : 'months'}`;
    return `${Math.floor(months / 12)}y ${months % 12}m`;
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/**
 * A stored day ('YYYY-MM-DD', 027's UTC day) as the away line says it: "3 Nov", with the year only when it is not this
 * year's ("3 Jan 2027"). Null for anything that is not a day.
 */
export function awayDayWords(day: unknown, now: Date | number): string | null {
    const d = isoDay(day);
    if (d === null) return null;
    const [y, m, dd] = d.split('-').map(Number);
    const year = new Date(typeof now === 'number' ? now : now.getTime()).getUTCFullYear();
    const words = `${dd} ${MONTH_SHORT[m - 1]}`;
    return y === year ? words : `${words} ${y}`;
}

/**
 * "Until 3 Nov": the away line's date, shared by the chip, the record header, the roster's Status column and the unit
 * page. Null when the member is not away: no day, or a last day already behind today's UTC day (a roster read
 * yesterday never says somebody is still away).
 */
export function awayUntilWords(awayUntil: unknown, now: Date | number): string | null {
    const d = isoDay(awayUntil);
    if (d === null) return null;
    const today = new Date(typeof now === 'number' ? now : now.getTime()).toISOString().slice(0, 10);
    if (d < today) return null;
    return `until ${awayDayWords(d, now)}`;
}

/** The whole away line, "Away until 3 Nov", or null when the member is not away. */
export function awayWords(awayUntil: unknown, now: Date | number): string | null {
    const until = awayUntilWords(awayUntil, now);
    return until === null ? null : `Away ${until}`;
}

/**
 * The names of every position a member holds (their open holdings, in the order taken up), each once; none is `[]`,
 * never a placeholder. The roster rows, the record and the profile draw all of them.
 */
export function positionNamesOf(user: { positions?: ReadonlyArray<{ name?: string | null } | null | undefined> | null } | null | undefined): string[] {
    const out: string[] = [];
    for (const p of Array.isArray(user?.positions) ? user.positions : []) {
        const name = text(p?.name);
        if (name !== null && !out.includes(name)) out.push(name);
    }
    return out;
}
