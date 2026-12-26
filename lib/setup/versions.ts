// Versions as the database's stamp writes them: '15.7.1-open', '16.0.10-open'.

export type Version = readonly [number, number, number];

/** What cannot be read is the first version of all: then everything newer applies, and every step here may run over what is done. */
export function versionOf(stamp: string | null | undefined): Version {
    const m = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(stamp ?? '');
    return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : [0, 0, 0];
}

export function isBefore(a: Version, b: Version): boolean {
    for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] < b[i];
    return false;
}
