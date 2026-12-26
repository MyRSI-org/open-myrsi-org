// Times compared as instants. Postgres hands a timestamptz back with six fractional digits and an offset; a JavaScript Date
// keeps three and prints Z. Compared as text, two spellings of one instant differ and two instants can sort wrongly, so the
// session code compares the instants. This module imports nothing.

/** An ISO time as whole microseconds since the epoch, or null when it is not one (the zone may be Z or an offset). */
export function instantMicros(value: unknown): number | null {
    if (typeof value !== 'string') return null;
    const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}(?::?\d{2})?)$/i.exec(value.trim());
    if (!m) return null;
    const zone = /^z$/i.test(m[4]) ? 'Z' : `${m[4].slice(0, 3)}:${m[4].replace(':', '').slice(3, 5).padEnd(2, '0')}`;
    const wholeSecondsMs = Date.parse(`${m[1]}T${m[2]}${zone}`);
    if (!Number.isFinite(wholeSecondsMs)) return null;
    return wholeSecondsMs * 1000 + Number((m[3] ?? '').slice(0, 6).padEnd(6, '0'));
}

/** Whether two values are times naming the same instant. Either one not a time: false. */
export function sameInstant(a: unknown, b: unknown): boolean {
    const x = instantMicros(a);
    return x !== null && x === instantMicros(b);
}
