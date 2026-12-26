/**
 * How money is written. Pure: no React, no supabase, so it compiles under both tsconfigs and the kit's `Money` and
 * the CSV agree on every figure.
 *
 * aUEC is an integer: never a decimal. Figures are grouped in thousands with a comma (one format for every member, as
 * the ledger is shared), the sign is a real minus (U+2212), and the unit is written after the figure. Compact figures
 * (2.1M) are for a legend only: a ledger, a balance or a confirm always prints the whole number.
 */

const GROUPED = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0, useGrouping: true });

/** The minus sign every signed figure uses (U+2212), never a hyphen. */
export const MINUS = '−';

/** The unit, written after the figure. */
export const AUEC = 'aUEC';

/** A whole aUEC figure for display, unsigned: `9,240,000`. A non-finite input is null (the caller says "unavailable"). */
export function formatAuec(amount: number): string | null {
    if (typeof amount !== 'number' || !Number.isFinite(amount)) return null;
    return GROUPED.format(Math.abs(Math.trunc(amount)));
}

/** `+840,000`, `−412,000`, `0`. Zero carries no sign. */
export function formatSignedAuec(amount: number): string | null {
    const body = formatAuec(amount);
    if (body === null) return null;
    const n = Math.trunc(amount);
    if (n > 0) return `+${body}`;
    if (n < 0) return `${MINUS}${body}`;
    return body;
}

/** Which way money moved: in (above zero), out (below zero) or nothing (a paired net zero). */
export type MoneyFlow = 'in' | 'out' | 'none';
export function moneyFlow(amount: number): MoneyFlow {
    const n = Math.trunc(amount);
    return n > 0 ? 'in' : n < 0 ? 'out' : 'none';
}

/**
 * The legend form: `2.1M`, `870K`, `310K`, `950`. One decimal only under ten of a unit, never a trailing `.0`; the
 * sign is dropped (a legend reads magnitudes).
 */
export function compactAuec(amount: number): string | null {
    if (typeof amount !== 'number' || !Number.isFinite(amount)) return null;
    const n = Math.abs(Math.trunc(amount));
    const unit = (value: number, suffix: string): string => {
        const fixed = value < 10 ? value.toFixed(1) : String(Math.round(value));
        return `${fixed.replace(/\.0$/, '')}${suffix}`;
    };
    if (n >= 1_000_000_000) return unit(n / 1_000_000_000, 'B');
    if (n >= 1_000_000) return unit(n / 1_000_000, 'M');
    if (n >= 10_000) return unit(n / 1_000, 'K');
    return GROUPED.format(n);
}

/**
 * Whole percentages of a total that sum to 100 (largest remainder), so "AVAILABLE 80% · COMMITTED 20%" never reads 99
 * or 101. A total at or below zero gives zeros.
 */
export function wholePercents(parts: readonly number[]): number[] {
    const clean = parts.map((p) => (Number.isFinite(p) && p > 0 ? p : 0));
    const total = clean.reduce((t, p) => t + p, 0);
    if (total <= 0) return clean.map(() => 0);
    const raw = clean.map((p) => (p / total) * 100);
    const floors = raw.map(Math.floor);
    let left = 100 - floors.reduce((t, p) => t + p, 0);
    const order = raw.map((r, i) => ({ i, frac: r - Math.floor(r) })).sort((a, b) => b.frac - a.frac);
    for (const { i } of order) {
        if (left <= 0) break;
        if (clean[i] > 0) {
            floors[i] += 1;
            left -= 1;
        }
    }
    return floors;
}

/** Parses what a member typed as a whole aUEC figure: digits, with optional commas, spaces or dots as grouping. */
export function parseAuecInput(raw: string): number | null {
    const t = String(raw ?? '').trim().replace(/[\s,._']/g, '');
    if (!/^[0-9]{1,15}$/.test(t)) return null;
    const n = Number(t);
    return Number.isSafeInteger(n) ? n : null;
}
