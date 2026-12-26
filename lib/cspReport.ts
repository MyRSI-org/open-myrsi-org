// What a content policy report may put in the log. Anybody can post one, and a real one carries whole addresses: a page's query can
// hold a sign-in code, a blocked address can hold whatever was being sent to it. The log needs the directive, whose address was
// blocked and which page it happened on: an origin, and a path.

/** The words a browser writes in place of an address it will not name. */
const KEYWORDS = new Set(['inline', 'eval', 'wasm-eval', 'self', 'data', 'blob', 'about', 'trusted-types-policy', 'trusted-types-sink']);
const PATH_MAX = 120;

function addressOf(raw: unknown): URL | string | null {
    if (typeof raw !== 'string' || raw === '') return null;
    const word = raw.toLowerCase();
    if (KEYWORDS.has(word)) return word;
    try {
        return new URL(raw.slice(0, 2048));
    } catch {
        return null;
    }
}

/** Whose it is: the origin, the scheme of one that has none (data:, blob:), or the browser's own word. */
function originOf(raw: unknown): string | null {
    const a = addressOf(raw);
    if (a === null || typeof a === 'string') return a;
    return /^(https?|wss?):$/.test(a.protocol) ? `${a.protocol}//${a.host}`.slice(0, PATH_MAX) : a.protocol.slice(0, 40);
}

/** Which page: origin and path, never the query or the fragment. */
function pageOf(raw: unknown): string | null {
    const a = addressOf(raw);
    if (a === null || typeof a === 'string') return a;
    return /^https?:$/.test(a.protocol) ? `${a.protocol}//${a.host}${a.pathname}`.slice(0, PATH_MAX) : a.protocol.slice(0, 40);
}

export interface CspReportLine { directive: string | null; blocked: string | null; page: string | null; source: string | null }

/** A report's line, from either shape a browser sends ([{ body }] or { 'csp-report' }); null for anything else. */
export function cspReportLine(body: unknown): CspReportLine | null {
    const r: unknown = Array.isArray(body) ? (body[0] as { body?: unknown } | null | undefined)?.body : (body as Record<string, unknown> | null | undefined)?.['csp-report'];
    if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
    const of = (...names: string[]): unknown => names.map((n) => (r as Record<string, unknown>)[n]).find((v) => typeof v === 'string' && v !== '');
    const directive = of('effective-directive', 'violated-directive', 'effectiveDirective');
    return {
        // `violated-directive` is the directive and its sources: its first word alone.
        directive: typeof directive === 'string' && /^[a-z-]{1,40}$/.test(directive.split(' ', 1)[0]) ? directive.split(' ', 1)[0] : null,
        blocked: originOf(of('blocked-uri', 'blockedURL')),
        page: pageOf(of('document-uri', 'documentURL')),
        source: originOf(of('source-file', 'sourceFile')),
    };
}
