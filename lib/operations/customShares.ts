// A Custom split's shares (operation:set_payout_splits): pure and import-free, so the debrief's editor and the server
// keep ONE rule. A share is a finite number from 0 to 100 with at most two decimals, and the shares make 100 exactly,
// counted in whole hundredths: no tolerance, so no share can be paid by a sum that hides another below zero.

/** A share in whole hundredths of a percent; null when it is not a share. */
export function shareHundredths(value: unknown): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) return null;
    const hundredths = Math.round(value * 100);
    return Math.abs(value * 100 - hundredths) < 1e-6 ? hundredths : null;
}

/** Whether every value is a share and together they are 100% exactly. */
export function sharesMakeAll(values: readonly unknown[]): boolean {
    let sum = 0;
    for (const v of values) {
        const h = shareHundredths(v);
        if (h === null) return false;
        sum += h;
    }
    return sum === 10_000;
}

/** An even split of 100% among `count`, exact: the hundredths left over go one each to the first. */
export function evenShares(count: number): number[] {
    if (!Number.isSafeInteger(count) || count < 1) return [];
    const each = Math.floor(10_000 / count);
    const left = 10_000 - each * count;
    return Array.from({ length: count }, (_, i) => (each + (i < left ? 1 : 0)) / 100);
}
