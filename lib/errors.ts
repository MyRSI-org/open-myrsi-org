// Server-side error classification for the RPC 500 catch-all.
//
// The dispatcher currently passes `error.message` straight to the client.
// That's safe for the codebase's intentional `throw new Error('User-friendly
// copy')` pattern, but it leaks schema names, query fragments, and Postgres
// constraint names when a raw Supabase error or a Node system error bubbles
// up. This module identifies the unsafe shapes so the dispatcher can replace
// their message with a generic one before responding.

interface MaybeStructuredError {
    code?: unknown;
    details?: unknown;
    hint?: unknown;
    name?: unknown;
    errno?: unknown;
    syscall?: unknown;
    /** An HTTP status relayed from an upstream we called — see the arm below. */
    status?: unknown;
    /** Stripe's spelling of the same upstream status (StripeError sets `statusCode`, never `status`). */
    statusCode?: unknown;
    /** Stripe's raw API error body and its error type (`StripeAuthenticationError`, ...). */
    raw?: unknown;
    type?: unknown;
}

/**
 * Native engine error constructors. "Cannot read properties of undefined (reading
 * 'organization_id')", "x.map is not a function", "Unexpected token < in JSON at
 * position 0". That is a crash report, never deliberate user-facing copy: nothing
 * in this repo throws one on purpose (there is no `throw new TypeError|RangeError|
 * ReferenceError|SyntaxError|EvalError|URIError` anywhere), so forwarding the
 * message only ever hands a caller a description of an internal failure.
 *
 * Matched by NAME first so it still holds for an error that crossed a realm/vm
 * boundary (undici's `TypeError: fetch failed`, a worker thread) where instanceof
 * is false; instanceof is then checked as a fallback so an engine or transpiler
 * that reports a different `name` still fails CLOSED.
 *
 * Deliberately NOT listed: plain `Error`. `throw new Error('user-facing copy')`
 * is this codebase's intentional business-error idiom and must keep reaching the
 * client — that, and SecurityDenial (whose `name` is its own), are why this is a
 * name allowlist rather than "anything that isn't Error.prototype".
 */
const NATIVE_ENGINE_ERROR_NAMES: ReadonlySet<string> = new Set([
    'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'EvalError', 'URIError', 'AggregateError',
]);

/**
 * Words that start with an identifier and a colon (`deleteUnitPost: …`, `operation:create: …`, `hrCases: 23505`) are ours, not
 * the caller's: a function, a table or an action named, often with a Postgres code after it. Security stage 1 (LOW 9, sweep
 * item 4): 2,316 plain Errors in api/ and lib/ have this shape, and every one reached the caller's 500 verbatim. A refusal
 * meant for the caller is written as plain words (tests/refusalWordsPlain.test.ts holds every SecurityDenial to it).
 * The lead's last colon is followed by a space or the end: a first word that only holds a colon is a name in the caller's
 * own words (`warrant:view is no longer used ...`, a place called `Lorville:Teasa`), and those reach them.
 */
const IDENTIFIER_LEAD = /^\s*[A-Za-z_$][\w$.]*(?::[\w$]+)*:(?=\s|$)/;

/**
 * A caught error's words for a caller who is answered without the dispatcher's catch (a result field, a 400 built from a check's
 * refusal): its own words when isOpaqueServerError would forward them, else `fallback`. Reading 8, on every path.
 */
export function callerWordsOf(e: unknown, fallback: string): string {
    return e instanceof Error && !isOpaqueServerError(e) ? e.message : fallback;
}

/** Does `words` start with an identifier and a colon (our own name, never copy for a caller)? */
export function startsWithIdentifier(words: string): boolean {
    return IDENTIFIER_LEAD.test(words);
}

/**
 * Return true when `e` looks like a Supabase PostgrestError/AuthError, a Node
 * system error, or a native engine error (TypeError & friends) — anything whose
 * `message` may include schema/SQL/infra detail, or our own identifiers, that we
 * don't want to forward to clients. Supabase errors are plain objects (not Error
 * subclasses) when they bubble through `throw error;`, so anything thrown that is
 * not an Error is opaque; an Error is matched on its structural shape, a heuristic
 * and not exhaustive.
 */
export function isOpaqueServerError(e: unknown): boolean {
    if (e == null || typeof e !== 'object') return false;
    // A thrown plain object is a library's error value, never our copy: nothing here throws one on purpose. PostgREST
    // answered by a non-JSON page (Cloudflare's 522 in front of Supabase) is exactly { message: <the whole HTML> }, with no
    // code, details or hint to know it by, and that page names the project's host.
    if (!(e instanceof Error)) return true;
    const err = e as MaybeStructuredError;

    // Supabase PostgrestError: { message, code: 'PGRST...', details, hint }
    // Supabase AuthError: { name: 'AuthError' | 'AuthApiError', ... }
    // Node system error (DNS/socket/fs): { code: 'ECONNREFUSED' | ..., errno, syscall }
    if (typeof err.code === 'string' && err.code.length > 0) return true;
    if (typeof err.errno === 'number' || typeof err.syscall === 'string') return true;
    // An error carrying a numeric HTTP `status` came off the WIRE, not out of our own
    // code — an upstream response we relayed a failure for. Its message is upstream
    // text by construction and must never reach a client. This closes the blind spot
    // that let livekit-server-sdk's TwirpError, whose message IS the upstream response
    // body, be forwarded verbatim.
    //
    // Deliberately narrow: NOT a default-deny for unknown Error subclasses, which
    // would silently turn BanCheckUnavailable's intentional user-facing copy into an
    // opaque 500. `httpStatus` is a different, already-correct field and is untouched.
    if (typeof err.status === 'number' && Number.isFinite(err.status)) return true;
    // Stripe's errors carry the same upstream status as `statusCode`, the API's own body as `raw` and a `type` named
    // `Stripe...`, with a plain 'Error' name and a `code` only when Stripe sent one: an authentication error after a key
    // rotation, a connection error or the server settings' "no configuration" text has none. Their words are Stripe's
    // (the live or test mode, a masked key, the dashboard's settings path) and reach no caller. Checked by shape so this
    // module imports no Stripe.
    if (typeof err.statusCode === 'number' && Number.isFinite(err.statusCode)) return true;
    if (err.raw !== null && typeof err.raw === 'object') return true;
    if (typeof err.type === 'string' && err.type.startsWith('Stripe')) return true;
    if (typeof err.name === 'string' && err.name.startsWith('Auth')) return true;
    if (typeof err.details === 'string' || typeof err.hint === 'string') return true;

    // Native engine errors — a bug in OUR code, not a message for the caller.
    // A bare TypeError carries no code/errno/details, so without this every
    // "Cannot read properties of undefined (reading 'x')" was forwarded verbatim.
    if (typeof err.name === 'string' && NATIVE_ENGINE_ERROR_NAMES.has(err.name)) return true;
    if (
        e instanceof TypeError || e instanceof RangeError || e instanceof ReferenceError ||
        e instanceof SyntaxError || e instanceof EvalError || e instanceof URIError ||
        e instanceof AggregateError
    ) return true;

    // An Error with no words, or words that start with our own identifier (a function, table or action name, often a
    // Postgres code after it): a fault report, never copy for the caller. Plain words still reach them.
    if (typeof e.message !== 'string' || e.message.trim() === '' || startsWithIdentifier(e.message)) return true;

    return false;
}

/**
 * Thrown by authorization/security guards (cross-org access, role escalation,
 * cross-org resource links, etc.) in place of a bare `Error`. It carries the
 * structured audit metadata so the RPC dispatcher's catch-all can emit a single
 * canonical security-audit record — enriched with the actor/IP/org context the
 * dispatcher already holds — WITHOUT every guard having to thread that context
 * down through the db layer.
 *
 * Client behaviour is unchanged: `message` stays the existing user-facing copy,
 * and because a SecurityDenial has no `code`/`errno`/`syscall`, its `name` does
 * not start with `Auth`, and `SecurityDenial` is not one of the native engine
 * error names, `isOpaqueServerError()` returns false for it — so the dispatcher
 * forwards `message` exactly as it did for the bare `Error` this replaces.
 * Pass ONLY non-identifying ids in `fields` (org id, numeric user id,
 * target ids) — never tokens, secrets, emails, or Discord ids.
 */
export class SecurityDenial extends Error {
    readonly auditEvent: string;
    readonly outcome: string;
    readonly auditFields: Record<string, unknown>;

    constructor(
        clientMessage: string,
        opts: { auditEvent: string; outcome?: string; fields?: Record<string, unknown> },
    ) {
        super(clientMessage);
        this.name = 'SecurityDenial';
        this.auditEvent = opts.auditEvent;
        this.outcome = opts.outcome ?? 'denied';
        this.auditFields = opts.fields ?? {};
        // Restore the prototype chain so `instanceof SecurityDenial` holds even
        // if this is ever down-compiled below ES2015.
        Object.setPrototypeOf(this, SecurityDenial.prototype);
    }
}

/**
 * A denial the client is meant to RENDER, not merely be told about.
 *
 * A plain SecurityDenial reaches the browser as HTTP 500 with a bare message —
 * fine for "Insufficient permissions", useless for a state the user is supposed
 * to see explained (an org ban, with its reason and expiry). This subclass adds
 * the three things such a screen needs: a machine-readable code the client can
 * branch on, a payload to render, and a status that is not 500.
 *
 * WHY `clientCode` AND NOT `code`: isOpaqueServerError() above returns true for
 * ANY object carrying a non-empty string `code` — that is exactly how it
 * recognises Postgrest and Node system errors. Naming this field `code` would
 * make the dispatcher classify every denial as an opaque server error and
 * replace `message` with 'An internal server error occurred.', so the screen
 * this class exists to drive would render an empty box. Do not rename it.
 *
 * `data` is sent VERBATIM to the client, so it carries only what that client is
 * entitled to see about ITSELF (e.g. their own ban's reason and expiry) — never
 * another user's data, never anything the audit rules keep out of `fields`.
 *
 * Being a SecurityDenial, it still emits exactly one canonical audit record
 * through the dispatcher's existing catch — the rendering is additive.
 */
export class RenderableDenial extends SecurityDenial {
    /** Machine-readable discriminator, e.g. 'ORG_BANNED'. NOT named `code` — see above. */
    readonly clientCode: string;
    readonly httpStatus: number;
    /** Rendered by the client as-is. Must be safe for the recipient to see. */
    readonly clientData: Record<string, unknown>;

    constructor(
        clientMessage: string,
        opts: {
            auditEvent: string;
            clientCode: string;
            outcome?: string;
            fields?: Record<string, unknown>;
            /** Defaults to 403. Never use 401: the client hard-redirects on it
             *  (services/apiService.ts handleResponseError), which destroys the
             *  very screen this payload exists to render. */
            httpStatus?: number;
            data?: Record<string, unknown>;
        },
    ) {
        super(clientMessage, opts);
        this.name = 'RenderableDenial';
        this.clientCode = opts.clientCode;
        this.httpStatus = opts.httpStatus ?? 403;
        this.clientData = opts.data ?? {};
        Object.setPrototypeOf(this, RenderableDenial.prototype);
    }
}

/** Signing in with no org to sign in to. One wording and one audit event, the dispatcher's and the handlers'. */
export function noOrgSignInDenial(): SecurityDenial {
    return new SecurityDenial("This page is not an organisation. Open your organisation's own address to sign in.", {
        auditEvent: 'authz.sign_in.no_org.denied',
        fields: {},
    });
}

/** Said when a write must tell a Client from a member and the org's system Client role cannot be placed (none, two, renamed). */
export const CLIENT_ROLE_UNPLACED_WORDS = "Nothing was changed: this org's Client role couldn't be identified.";

/**
 * The refusal (503, in words) of a write that must tell a Client from a member while the system Client role cannot be
 * placed (seededClientRole). `fields` carries only the org and target ids.
 */
export function clientRoleUnplacedDenial(fields: Record<string, unknown>): RenderableDenial {
    return new RenderableDenial(CLIENT_ROLE_UNPLACED_WORDS, {
        auditEvent: 'authz.client_role.unplaced', outcome: 'refused', clientCode: 'CLIENT_ROLE_UNPLACED', httpStatus: 503, fields,
    });
}

/**
 * An act that failed after part of it had landed (the record's clearance save whose level was written and whose markers were
 * not): its words reach the caller as any error's do, with `code` (`clientCode`, WROTE_THEN_FAILED unless the act names its
 * own) so a screen can tell "partly saved" from "nothing saved", and the dispatcher still files the console's audit line for
 * the act (recordConsoleChange), so a write that landed is never silent in the org's audit log.
 */
export class WroteThenFailed extends Error {
    readonly clientCode: string;
    constructor(message: string, clientCode = 'WROTE_THEN_FAILED') {
        super(message);
        this.name = 'WroteThenFailed';
        this.clientCode = clientCode;
    }
}

/**
 * A refusal in words from a the operator act, with its status: the operator did nothing wrong, so it is not a SecurityDenial
 * (no audit record, no 403), and it is not a failure (no "FAILED" row, no 500). `clientCode`, never `code`: see RenderableDenial.
 * `errors` is field-by-field words for a form, the same words as `message`. `attempted`: the act had already written when it
 * was refused (Repair structure's re-seed), so the portal still files its "FAILED (may be partially applied)" row before the words.
 */
export class PlatformRefusal extends Error {
    readonly httpStatus: number;
    readonly clientCode: string;
    readonly errors?: ReadonlyArray<{ field: string; message: string }>;
    readonly attempted: boolean;

    constructor(message: string, opts: { httpStatus: number; clientCode: string; errors?: ReadonlyArray<{ field: string; message: string }>; attempted?: boolean }) {
        super(message);
        this.name = 'PlatformRefusal';
        this.httpStatus = opts.httpStatus;
        this.clientCode = opts.clientCode;
        this.errors = opts.errors;
        this.attempted = opts.attempted === true;
    }
}

/** A role guard reached with no actor: a fault of ours, refused in words. */
export const ACTOR_UNKNOWN_WORDS = "Nothing was changed: who is making this change couldn't be told.";

/**
 * A guard's refusal in plain words with the status it deserves (403 unless said), never a 500 and never one of our names. One
 * audit record through the dispatcher's catch, as every SecurityDenial. `fields` carry ids only.
 */
export function refusedDenial(words: string, opts: { auditEvent: string; fields?: Record<string, unknown>; httpStatus?: number; clientCode?: string }): RenderableDenial {
    return new RenderableDenial(words, {
        auditEvent: opts.auditEvent,
        clientCode: opts.clientCode ?? 'REFUSED',
        httpStatus: opts.httpStatus ?? 403,
        fields: opts.fields ?? {},
    });
}

/**
 * A partner key's lookup that could not be done (the database's fault, never the key's): verifyApiKey throws it, so a fault
 * is never read as a refused key. The feed door answers 503 in words; the scheduled pull records the pull `failed`.
 * Its message is ours and names no key.
 */
export class ApiKeyLookupFailed extends Error {
    constructor() {
        super('The key could not be checked.');
        this.name = 'ApiKeyLookupFailed';
    }
}
