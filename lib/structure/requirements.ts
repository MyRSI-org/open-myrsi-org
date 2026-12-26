/**
 * What a position asks of a member, and whether a member meets it — the shared checker.
 *
 * A position is a row of requirements: the unit it sits in and the lowest rank it advises (two columns on
 * `personnel_positions`), and any number of certifications, specialisations and one service time. EVERY ONE OF
 * THEM ADVISES. A requirement ranks people and warns; nothing that calls this module may refuse anybody a seat,
 * an application, an assignment or a promotion on its answer. The console's preview (who would fall below a
 * raised bar), HR's openings, the Academy and operation seats call `meetsPosition` and SAY what it found.
 *
 * Pure — no I/O. The facts come from the server (lib/db/structureMeets.ts) or a test; the same words reach the
 * client.
 */

/** ranks.abbreviation — 1 to 8 characters (CHECK ranks_abbreviation_shape). */
export const RANK_ABBREVIATION_MAX = 8;
/** A rank's name, as the console accepts it. */
export const RANK_NAME_MAX = 60;
/** A position's name and description, as the console accepts them. */
export const POSITION_NAME_MAX = 80;
export const POSITION_DESCRIPTION_MAX = 2_000;
export const POSITION_ICON_MAX = 64;
/** position_requirements.tenure_days — a day to ten years (CHECK position_requirements_tenure_days_range). */
export const TENURE_DAYS_MIN = 1;
export const TENURE_DAYS_MAX = 3650;
/** The most requirement rows one position carries (the action refuses more, never truncates). */
export const POSITION_REQUIREMENTS_MAX = 20;

/** position_requirements.kind (CHECK position_requirements_kind_check), in this order. */
export const POSITION_REQUIREMENT_KINDS = ['certification', 'specialisation', 'tenure_days'] as const;
export type PositionRequirementKind = typeof POSITION_REQUIREMENT_KINDS[number];

/** One requirement row, as the server sends it and an action takes it. */
export type PositionRequirement =
    | { kind: 'certification'; certificationId: number }
    | { kind: 'specialisation'; specialisationId: number }
    | { kind: 'tenure_days'; days: number };

/** The bar a position sets. Null = not set ("No unit", "Any rank"): absent, never faked. */
export interface PositionBar {
    unitId: number | null;
    minRankId: number | null;
    requirements: readonly PositionRequirement[];
}

/** What the checker knows about one member. */
export interface MemberFacts {
    userId: number;
    unitId: number | null;
    rankId: number | null;
    certificationIds: ReadonlySet<number>;
    /**
     * Of the certifications held, those past their refresh interval (lib/certCurrency.ts). A held, stale certificate is a
     * gap that reads "needs review": the member keeps it, and it only advises. Absent = none.
     */
    staleCertificationIds?: ReadonlySet<number>;
    specialisationIds: ReadonlySet<number>;
    /** When their time in the org started (users.tenure_start_date, else their row's created_at). Null = unknown. */
    serviceStart: string | null;
}

/** One way a member falls short. A certification held but stale carries `stale: true` ("needs review"). */
export type RequirementGap =
    | { kind: 'unit'; unitId: number }
    | { kind: 'rank'; minRankId: number; rankId: number | null }
    | { kind: 'certification'; certificationId: number; stale?: true }
    | { kind: 'specialisation'; specialisationId: number }
    | { kind: 'tenure_days'; days: number; served: number | null };

export interface MeetResult {
    /** How many of the bar's parts the member meets. */
    met: number;
    /** How many parts the bar has (unit and rank count when set; every requirement row counts once). */
    of: number;
    meets: boolean;
    gaps: RequirementGap[];
}

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The rank ladder: most senior first. Ordered by sort_order, then id (a tie on sort_order — every legacy rank sat at
 * 0 — is broken the same way every time). A rank's place is its index; lower is more senior.
 */
export function ladderOf(ranks: ReadonlyArray<{ id: number; sortOrder: number | null }>): Map<number, number> {
    const sorted = [...ranks].sort((a, b) => ((a.sortOrder ?? 0) - (b.sortOrder ?? 0)) || (a.id - b.id));
    return new Map(sorted.map((r, i) => [r.id, i]));
}

/** Whole days served at `nowMs`, or null when the start is unknown or unreadable. Never negative. */
export function daysServed(serviceStart: string | null, nowMs: number): number | null {
    if (!serviceStart) return null;
    const t = Date.parse(serviceStart);
    if (!Number.isFinite(t)) return null;
    return Math.max(0, Math.floor((nowMs - t) / DAY_MS));
}

/**
 * Does `member` meet `bar`? Advice only. The unit is met by the member's own unit (a sub-unit is not the unit); the
 * minimum rank by a rank at least as senior on `ladder` (a member with no rank, or a rank the ladder does not know,
 * falls short); a certification or specialisation by holding it, and a certification held but stale (past its refresh
 * interval) is still a gap, `stale: true`, counted as unmet; the service time by whole days served.
 */
export function meetsPosition(member: MemberFacts, bar: PositionBar, ladder: ReadonlyMap<number, number>, nowMs: number): MeetResult {
    const gaps: RequirementGap[] = [];
    let of = 0;
    if (bar.unitId !== null) {
        of += 1;
        if (member.unitId !== bar.unitId) gaps.push({ kind: 'unit', unitId: bar.unitId });
    }
    if (bar.minRankId !== null) {
        of += 1;
        const need = ladder.get(bar.minRankId);
        const have = member.rankId === null ? undefined : ladder.get(member.rankId);
        if (need === undefined || have === undefined || have > need) gaps.push({ kind: 'rank', minRankId: bar.minRankId, rankId: member.rankId });
    }
    for (const r of bar.requirements) {
        of += 1;
        if (r.kind === 'certification') {
            if (!member.certificationIds.has(r.certificationId)) gaps.push({ kind: 'certification', certificationId: r.certificationId });
            else if (member.staleCertificationIds?.has(r.certificationId)) gaps.push({ kind: 'certification', certificationId: r.certificationId, stale: true });
        } else if (r.kind === 'specialisation') {
            if (!member.specialisationIds.has(r.specialisationId)) gaps.push({ kind: 'specialisation', specialisationId: r.specialisationId });
        } else {
            const served = daysServed(member.serviceStart, nowMs);
            if (served === null || served < r.days) gaps.push({ kind: 'tenure_days', days: r.days, served });
        }
    }
    return { met: of - gaps.length, of, meets: gaps.length === 0, gaps };
}

/** A requirement's identity within its position (one row per position and target — 017's unique indexes). */
export const requirementKey = (r: PositionRequirement): string =>
    r.kind === 'certification' ? `certification:${r.certificationId}`
        : r.kind === 'specialisation' ? `specialisation:${r.specialisationId}`
            : 'tenure_days';

/**
 * A client's requirement list, refused (never repaired) when it is not one: an array of at most
 * POSITION_REQUIREMENTS_MAX rows, each exactly one kind with its one positive id or 1-3650 days, no target twice and
 * at most one service time. Throws the words to show. The ids are NOT checked here: the server asserts each one is
 * this org's before anything is written.
 */
export function parseRequirements(raw: unknown): PositionRequirement[] {
    if (!Array.isArray(raw)) throw new Error('Requirements must be a list.');
    if (raw.length > POSITION_REQUIREMENTS_MAX) throw new Error(`A position can have at most ${POSITION_REQUIREMENTS_MAX} requirements.`);
    const out: PositionRequirement[] = [];
    const seen = new Set<string>();
    for (const entry of raw) {
        const e = (entry ?? {}) as Record<string, unknown>;
        let r: PositionRequirement;
        if (e.kind === 'certification' && isId(e.certificationId)) r = { kind: 'certification', certificationId: e.certificationId };
        else if (e.kind === 'specialisation' && isId(e.specialisationId)) r = { kind: 'specialisation', specialisationId: e.specialisationId };
        else if (e.kind === 'tenure_days' && typeof e.days === 'number' && Number.isInteger(e.days)) {
            if (e.days < TENURE_DAYS_MIN || e.days > TENURE_DAYS_MAX) throw new Error(`Time in the org is ${TENURE_DAYS_MIN} to ${TENURE_DAYS_MAX} days.`);
            r = { kind: 'tenure_days', days: e.days };
        } else {
            throw new Error('A requirement is a certification, a specialisation or a number of days.');
        }
        const key = requirementKey(r);
        if (seen.has(key)) throw new Error('A requirement is listed twice.');
        seen.add(key);
        out.push(r);
    }
    return out;
}

/**
 * A rank's short name as the console stores it: trimmed; empty or null clears it; otherwise 1-8 characters with no
 * control character (the CHECK's rule). Over the cap is refused, never truncated. `undefined` = not sent.
 */
export function normaliseRankAbbreviation(raw: unknown): string | null | undefined {
    if (raw === undefined) return undefined;
    if (raw === null) return null;
    if (typeof raw !== 'string') throw new Error('A short name is text.');
    const v = raw.trim();
    if (v.length === 0) return null;
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f-\u009f]/.test(v)) throw new Error('A short name cannot hold a control character.');
    if (Array.from(v).length > RANK_ABBREVIATION_MAX) throw new Error(`A short name is at most ${RANK_ABBREVIATION_MAX} characters.`);
    return v;
}
