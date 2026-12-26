/** `major.minor.patch` as three numbers, or null. */
function parts(version: string): [number, number, number] | null {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(version);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** Negative when a is older than b, positive when newer, 0 when equal; null when either is not `major.minor.patch`. */
export function compareVersions(a: string, b: string): number | null {
    const x = parts(a);
    const y = parts(b);
    if (!x || !y) return null;
    for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
    return 0;
}
