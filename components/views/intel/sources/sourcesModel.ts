import type { IntelSourceTier } from '../../../../lib/intelVocab';
import type { SourceLine } from '../flowsModel';

/**
 * Sources, quieter (x6, the owner's 1 Dec reading of the Sources board): each source's agreement as a precise figure on one
 * 0 to 100 scale with its overlap, the drift that moved a source down with its reason and date, and the table. Pure: the
 * screen's rules, so a test can pin each one. The nightly's numbers are the server's (lib/db/sweeps/intel.ts
 * AGREEMENT_MIN_OVERLAP and DRIFT_BELOW_RATE); these copies are held equal to them by tests/intelSourcesQuiet.test.ts.
 */

/** A rate is measured only from this many shared subjects (the nightly's AGREEMENT_MIN_OVERLAP). */
export const AGREEMENT_SHARED_NEEDED = 10;
/** Under this rate the nightly lowers a source one tier (DRIFT_BELOW_RATE): the line drawn on the scale. */
export const DRIFT_LINE = 0.5;

export const TIER_WEIGHT: Readonly<Record<Exclude<IntelSourceTier, 'blocked'>, string>> = Object.freeze({ trusted: '1.0', accepted: '0.5', review: '0.0' });

const TIER_WORD: Readonly<Record<IntelSourceTier, string>> = Object.freeze({ trusted: 'Trusted', accepted: 'Accepted', review: 'Review', blocked: 'Blocked' });
export const tierWord = (t: IntelSourceTier): string => TIER_WORD[t];

/**
 * The rate as a figure: whole percent, except where rounding would carry a rate under the drift line onto it (0.4996 is
 * "49.9%", never "50%", the figure a source is lowered under). Clamped to 0 to 100; never a figure for a non-number.
 */
export function agreementFigure(rate: number): string {
    const r = Math.max(0, Math.min(1, rate));
    const whole = Math.round(r * 100);
    if (r < DRIFT_LINE && whole >= DRIFT_LINE * 100) return `${(Math.floor(r * 1000) / 10).toFixed(1)}%`;
    return `${whole}%`;
}

export type Agreement =
    | { kind: 'measured'; rate: number; figure: string; shared: number | null; under: boolean }
    | { kind: 'thin'; shared: number | null }
    | { kind: 'unmeasured' }
    | { kind: 'blocked' };

/**
 * Where a source stands on agreement: a blocked source is never measured; a feed with no tier row, or a row the nightly never
 * measured (`agreementAt` null), is "Not measured yet"; a measured rate under AGREEMENT_SHARED_NEEDED shared subjects is never
 * a figure (the server writes none; a row that carried one anyway is still too thin to draw).
 */
export function agreementOf(l: Pick<SourceLine, 'tier' | 'row'>): Agreement {
    if (l.tier === 'blocked') return { kind: 'blocked' };
    const r = l.row;
    if (!r || r.agreementAt === null) return { kind: 'unmeasured' };
    const shared = r.agreementOverlap !== null && Number.isSafeInteger(r.agreementOverlap) && r.agreementOverlap >= 0 ? r.agreementOverlap : null;
    const rate = r.agreementRate;
    if (rate === null || !Number.isFinite(rate) || (shared !== null && shared < AGREEMENT_SHARED_NEEDED)) return { kind: 'thin', shared };
    return { kind: 'measured', rate: Math.max(0, Math.min(1, rate)), figure: agreementFigure(rate), shared, under: rate < DRIFT_LINE };
}

const sharedWords = (n: number): string => `${n.toLocaleString('en-GB')} shared`;

/** The words beside a source: "84% over 31 shared", "Not enough overlap (6 shared, 10 needed)", "Not measured yet". */
export function agreementWordsOf(a: Agreement): string {
    switch (a.kind) {
        case 'measured': return a.shared !== null ? `${a.figure} over ${sharedWords(a.shared)}` : a.figure;
        case 'thin': return a.shared !== null ? `Not enough overlap (${sharedWords(a.shared)}, ${AGREEMENT_SHARED_NEEDED} needed)` : 'Not enough overlap';
        case 'unmeasured': return 'Not measured yet';
        default: return 'Hidden entirely';
    }
}

export interface ScaleMark { key: string; name: string; tier: IntelSourceTier; figure: string; rate: number; shared: number | null; under: boolean }
export interface OffScale { key: string; name: string; words: string }

/**
 * The scale: every measured source at its rate, highest first; every source that is not blocked and has no figure off it,
 * with its words. A blocked source is on neither (it is hidden from everyone; the table says so).
 */
export function agreementScale(lines: readonly SourceLine[]): { marks: ScaleMark[]; off: OffScale[] } {
    const marks: ScaleMark[] = [];
    const off: OffScale[] = [];
    for (const l of lines) {
        const a = agreementOf(l);
        if (a.kind === 'measured') marks.push({ key: l.key, name: l.name, tier: l.tier, figure: a.figure, rate: a.rate, shared: a.shared, under: a.under });
        else if (a.kind !== 'blocked') off.push({ key: l.key, name: l.name, words: agreementWordsOf(a) });
    }
    marks.sort((x, y) => y.rate - x.rate || x.name.localeCompare(y.name));
    return { marks, off };
}

/** The tier a drift came down from: one step up (the nightly lowers one step at a time, never below Review). */
const RESTORE: Readonly<Partial<Record<IntelSourceTier, IntelSourceTier>>> = Object.freeze({ accepted: 'trusted', review: 'accepted' });

export interface Drift { line: SourceLine; at: string; reason: string | null; restoreTo: IntelSourceTier | null }

/**
 * The drifts standing: a source the nightly lowered and nobody has set since (a hand-set tier clears `drifted_at`), newest
 * first. Restore offers the tier it came down from; a blocked source is no drift (Block is the officer's own act).
 */
export function standingDrifts(lines: readonly SourceLine[]): Drift[] {
    return lines
        .filter((l) => l.tier !== 'blocked' && l.row !== null && typeof l.row.driftedAt === 'string' && Number.isFinite(Date.parse(l.row.driftedAt)))
        .map((l) => ({ line: l, at: l.row?.driftedAt ?? '', reason: l.row?.driftReason?.trim() ? l.row.driftReason.trim() : null, restoreTo: RESTORE[l.tier] ?? null }))
        .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

/** The one quiet line under a source's name: its kind, and when its tier was set, blocked or lowered. */
export function sourceSubline(l: Pick<SourceLine, 'kind' | 'tier' | 'tiered' | 'row'>, day: (iso: string) => string): string {
    const kind = l.kind === 'feed' ? 'Feed' : 'Partner org';
    const r = l.row;
    if (!l.tiered || !r) return `${kind} · no tier set`;
    if (l.tier === 'blocked') return `${kind} · blocked ${day(r.setAt)}`;
    if (r.driftedAt) return `${kind} · lowered ${day(r.driftedAt)}`;
    return `${kind} · ${tierWord(l.tier).toLowerCase()} since ${day(r.setAt)}`;
}

/** When the nightly last measured any of these sources (the newest `agreementAt`), or null when it never has. */
export function lastMeasured(lines: readonly SourceLine[]): string | null {
    let best: string | null = null;
    for (const l of lines) {
        const at = l.row?.agreementAt ?? null;
        if (at !== null && Number.isFinite(Date.parse(at)) && (best === null || Date.parse(at) > Date.parse(best))) best = at;
    }
    return best;
}
