import { log as baseLog } from './log.js';

const log = baseLog.child({ module: 'lib.rsi' });

// The handle's shape lives in the dependency-free lib/rsiHandle.ts so the wizard's HandleStep
// can run the SAME check in the browser (this module loads the logger, which reads process.env
// at import and cannot enter the client bundle). Re-exported so every server importer is unchanged.
import { isValidRsiHandle } from './rsiHandle.js';
export { isValidRsiHandle };

// Bound the outbound call. The URL is a fixed host with an encoded path
// segment, so this is not an SSRF surface — but an unbounded fetch still lets
// a slow upstream pin a request worker on the shared pool.
const RSI_FETCH_TIMEOUT_MS = 10_000;

/**
 * The FOUR honest outcomes of reading a citizen's public RSI profile for a code.
 * `rsi_unreachable` is its own state, distinct from the code being absent — one
 * says "keep waiting", the other says "you got something wrong" — and it is
 * legitimate output, never an exception: a polling client must be able to tell
 * the member "that is us waiting, not you failing".
 */
export type RsiCheck =
    | { status: 'found' }
    | { status: 'code_absent' }
    | { status: 'handle_not_found' }
    | { status: 'rsi_unreachable'; reason: 'timeout' | 'network' | 'http'; httpStatus?: number };

/** The fixed-text refusals the callers throw; kept here so the two shapes cannot drift. */
function invalidHandleError(rsiHandle: unknown): Error {
    return new Error(`RSI Handle "${String(rsiHandle).slice(0, 60)}" is not a valid handle.`);
}

function classifyFetchFailure(error: unknown): 'timeout' | 'network' {
    // AbortSignal.timeout() rejects with a DOMException named TimeoutError (an
    // AbortError on older runtimes); everything else is the socket/DNS layer.
    const name = error && typeof error === 'object' ? (error as { name?: unknown }).name : undefined;
    return name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network';
}

/**
 * Read the public citizen page ONCE and say which of the four states it is in.
 *
 * Never throws for the four outcomes; throws ONLY when the inputs are not shaped
 * like a handle / a code — those are programming or tampering errors, not states
 * of the world. Only the code is looked for; nothing else is read from the page.
 */
export async function checkRsiHandle(rsiHandle: string, code: string): Promise<RsiCheck> {
    if (!isValidRsiHandle(rsiHandle)) throw invalidHandleError(rsiHandle);
    // An empty/short code would make the bio.includes() check below pass against
    // effectively any bio — the verification has to have something to find.
    if (typeof code !== 'string' || code.trim().length < 6) {
        throw new Error('Verification code is missing or too short to verify.');
    }

    const url = `https://robertsspaceindustries.com/citizens/${encodeURIComponent(rsiHandle.trim())}`;
    let response: Response;
    try {
        response = await fetch(url, {
            signal: AbortSignal.timeout(RSI_FETCH_TIMEOUT_MS),
            headers: {
                // Setting a user-agent is good practice and can avoid some blocks
                'User-Agent': 'MyRSI-Dashboard-Verification/1.0'
            }
        });
    } catch (error: unknown) {
        const reason = classifyFetchFailure(error);
        log.warn('rsi profile unreachable', { reason, err: error });
        return { status: 'rsi_unreachable', reason };
    }

    // The answer must be RSI's own citizen page for THIS handle: a redirect that left the host, or landed on another page
    // of it, is not the handle's page, and nothing on it proves anything. RSI not answering as asked.
    if (!isCitizenPageOf(response.url, rsiHandle.trim())) {
        log.warn('rsi profile answered from another address', { reason: 'http' });
        return { status: 'rsi_unreachable', reason: 'http', httpStatus: response.status };
    }
    if (response.status === 404) return { status: 'handle_not_found' };
    if (!response.ok) {
        // Any other non-OK status (a 403 from the edge, a 429, a 5xx) is RSI not
        // answering — for every member at once, not this one failing.
        log.warn('rsi profile fetch refused', { reason: 'http', httpStatus: response.status });
        return { status: 'rsi_unreachable', reason: 'http', httpStatus: response.status };
    }

    let html: string;
    try {
        html = await response.text();
    } catch (error: unknown) {
        log.warn('rsi profile body unreadable', { err: error });
        return { status: 'rsi_unreachable', reason: 'network' };
    }

    // The code counts only in the citizen's OWN bio. A citizen page carries text other people write (the main
    // organisation's name, the rank title its leaders set), and a code found there proves nothing about who holds the
    // handle. A page with no bio block is a code not found: fail closed, and logged, since RSI changing its markup would
    // stop every verification at once and the operator must hear of it.
    const bio = citizenBioText(html);
    if (bio === null) {
        log.warn('rsi profile has no bio block: the code is read as absent');
        return { status: 'code_absent' };
    }
    return bio.includes(code) ? { status: 'found' } : { status: 'code_absent' };
}

/** RSI's hosts: the citizen page is read from the first, and a redirect may only land on one of them. */
const RSI_PAGE_HOSTS: readonly string[] = ['robertsspaceindustries.com', 'www.robertsspaceindustries.com'];

/**
 * Is this the address of the citizen page for `handle`: https on RSI's host, the path `/citizens/<handle>` (any case, an
 * optional language prefix such as `/en`, an optional last slash), nothing else. An empty address is a response nobody
 * fetched (a constructed one): it is the address that was asked for.
 */
export function isCitizenPageOf(address: string | undefined, handle: string): boolean {
    if (!address) return true;
    let parsed: URL;
    try { parsed = new URL(address); } catch { return false; }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) return false;
    if (!RSI_PAGE_HOSTS.includes(parsed.hostname.toLowerCase())) return false;
    const m = /^(?:\/[a-z]{2}(?:-[a-z]{2})?)?\/citizens\/([^/]+)\/?$/i.exec(parsed.pathname);
    if (!m) return false;
    let named: string;
    try { named = decodeURIComponent(m[1]); } catch { return false; }
    return named.toLowerCase() === handle.toLowerCase();
}

const BIO_CLASS = 'bio';
/** Elements whose content is text, never tags: a `<div class="bio">` inside one (a script's data, a title) opens nothing. */
const RAW_TEXT_TAGS: ReadonlySet<string> = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'noscript', 'iframe', 'noembed', 'noframes', 'template', 'plaintext']);
const TAG_NAME_RE = /<(\/?)([a-z][a-z0-9-]*)/iy;
/** One attribute of a tag's attribute text: its name, then a value quoted or bare. A quote opens a value only after `=`. */
const ATTR_RE = /([^\s/>=][^\s/>=]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

interface HtmlTag { name: string; closing: boolean; attrs: string; start: number; end: number }

/**
 * The next real tag at or after `from`, read as a browser reads one: comments and declarations passed over, a quoted
 * attribute value read whole (a `>` or a `class=` inside one is the value's text, never the tag's), the content of a
 * raw-text element (`RAW_TEXT_TAGS`) passed over to its close. Null at the end, and null where the markup breaks off (an
 * unclosed tag, quote, comment or raw-text element): what follows cannot be read as the page.
 */
function nextTag(html: string, from: number): HtmlTag | null {
    let i = from;
    for (;;) {
        const lt = html.indexOf('<', i);
        if (lt === -1) return null;
        if (html.startsWith('<!--', lt)) {
            const close = html.indexOf('-->', lt + 4);
            if (close === -1) return null;
            i = close + 3;
            continue;
        }
        const after = html[lt + 1];
        if (after === '!' || after === '?') {
            const close = html.indexOf('>', lt + 2);
            if (close === -1) return null;
            i = close + 1;
            continue;
        }
        TAG_NAME_RE.lastIndex = lt;
        const head = TAG_NAME_RE.exec(html);
        if (!head) { i = lt + 1; continue; }
        let j = lt + head[0].length;
        let quote = '';
        let lastSeen = '';
        for (; j < html.length; j++) {
            const c = html[j];
            if (quote) { if (c === quote) { quote = ''; lastSeen = c; } continue; }
            if (c === '>') break;
            if ((c === '"' || c === "'") && lastSeen === '=') { quote = c; continue; }
            if (!/\s/.test(c)) lastSeen = c;
        }
        if (j >= html.length) return null;
        return { name: head[2].toLowerCase(), closing: head[1] === '/', attrs: html.slice(lt + head[0].length, j), start: lt, end: j + 1 };
    }
}

/** Past a raw-text element's content: the index of its closing tag, or -1 if it never closes. */
function rawTextEnd(lower: string, tag: HtmlTag): number {
    if (tag.closing || !RAW_TEXT_TAGS.has(tag.name)) return tag.end;
    if (tag.name === 'plaintext') return -1;
    return lower.indexOf(`</${tag.name}`, tag.end);
}

/** The class list of a tag's FIRST `class` attribute (a browser keeps the first of a repeated attribute). */
function classListOf(attrs: string): string[] {
    ATTR_RE.lastIndex = 0;
    let a: RegExpExecArray | null;
    while ((a = ATTR_RE.exec(attrs)) !== null) {
        if (a[1].toLowerCase() !== 'class') continue;
        return (a[2] ?? a[3] ?? a[4] ?? '').split(/[\t\n\f\r ]+/);
    }
    return [];
}

/**
 * The text of the citizen's own bio: the FIRST element whose class list holds `bio` (RSI's profile draws it as
 * `<div class="entry bio"><span class="label">Bio</span><div class="value">...</div></div>`), read to its own closing
 * tag by counting the same tag name, its tags removed and its entities left as they are (a code is letters, digits and a
 * hyphen, which RSI never escapes). The class is read from a real opening tag's own `class` attribute (`nextTag`): text
 * another person writes is escaped on the page (`&lt;div class="bio"&gt;`), and where it stands inside an attribute value
 * (an org's name in a `title`), a script or a comment it is that value's text, so it cannot open a block of its own. Null
 * when the page has none, or its markup breaks off before the bio closes.
 */
export function citizenBioText(html: string): string | null {
    const lower = html.toLowerCase();
    let at = 0;
    for (;;) {
        const tag = nextTag(html, at);
        if (!tag) return null;
        at = rawTextEnd(lower, tag);
        if (at === -1) return null;
        if (tag.closing || RAW_TEXT_TAGS.has(tag.name) || !classListOf(tag.attrs).includes(BIO_CLASS)) continue;
        if (tag.attrs.trimEnd().endsWith('/')) return '';
        const end = closingIndex(html, lower, tag.name, tag.end);
        if (end === -1) return null;
        return html.slice(tag.end, end).replace(/<[^>]*>/g, ' ');
    }
}

/** Where the element of `name` opened just before `from` closes, counting the same tag nested inside it; -1 if never. */
function closingIndex(html: string, lower: string, name: string, from: number): number {
    let depth = 1;
    let at = from;
    for (;;) {
        const tag = nextTag(html, at);
        if (!tag) return -1;
        at = rawTextEnd(lower, tag);
        if (at === -1) return -1;
        if (tag.name !== name) continue;
        if (tag.closing) {
            depth -= 1;
            if (depth === 0) return tag.start;
        } else if (!tag.attrs.trimEnd().endsWith('/')) {
            depth += 1;
        }
    }
}

/**
 * The committing callers' contract, UNCHANGED: `true` = found, `false` = the code is
 * not on the page, and the two failure states throw the same messages they always
 * did. Implemented over checkRsiHandle so there is exactly one reader of the page.
 */
export async function verifyRsiHandle(rsiHandle: string, verificationCode: string): Promise<boolean> {
    const check = await checkRsiHandle(rsiHandle, verificationCode);
    switch (check.status) {
        case 'found': return true;
        case 'code_absent': return false;
        case 'handle_not_found':
            throw new Error(`RSI Handle "${rsiHandle}" not found. Please check for typos.`);
        case 'rsi_unreachable':
            // Generic error for network issues, etc.
            throw new Error('Could not connect to RobertsSpaceIndustries.com to verify your handle. Please try again later.', {
                cause: check.reason === 'http' ? new Error(`Failed to fetch RSI profile to verify. Status: ${check.httpStatus}`) : undefined,
            });
    }
}
