/**
 * PostgREST's `col=eq.<json>` on a jsonb column (`.filter(col, 'eq', JSON.stringify(v))`), as the database answers it: the
 * stored value and the filter's equal as jsonb, key order and spacing aside; a NULL column matches nothing. The fakes of the
 * service client use it for the module switches' compare-and-set (lib/db/organizations.ts updateOrgFeatures).
 */
const canon = (v: unknown): unknown => (v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v as Record<string, unknown>).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])]))
    : Array.isArray(v) ? v.map(canon) : v);

export function jsonbEquals(stored: unknown, filterValue: unknown): boolean {
    if (stored === null || stored === undefined) return false;
    let want: unknown = filterValue;
    if (typeof filterValue === 'string') {
        try {
            want = JSON.parse(filterValue);
        } catch {
            return false;
        }
    }
    return JSON.stringify(canon(stored)) === JSON.stringify(canon(want));
}
