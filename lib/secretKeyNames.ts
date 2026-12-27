/**
 * The secret-bearing key-name denylist, and the walker that applies it.
 *
 * WHY IT IS ITS OWN MODULE. This started as an inline failsafe inside api/query.ts's
 * `stripSecrets`, behind an allowlist rebuild of the known `*Config` blobs. The
 * allowlist is the real control; this is the net under it, for the setting nobody
 * remembers to add — an smtp_password, a new `*_webhook_secret`, a scalar `*_api_key`.
 *
 * The org EXPORTER dumps every settings row of an org into the owner's NDJSON, and it
 * had the allowlist half (it rebuilds four known blobs and drops two known keys) and no
 * net at all. Nothing leaks on HEAD — I checked the four blobs and the two dropped keys
 * against this regex — but a future secret-bearing settings blob would export by
 * default. Copying the regex into the exporter would have created exactly the drift
 * this repo keeps finding: two definitions of "looks like a secret", one of which gets
 * updated. So it moved here and both paths import it. A new answer built from settings
 * calls it too.
 */

/**
 * The Supabase names at the end are the keyless browser's: no browser holds a Supabase address or key, so `supabaseUrl`,
 * `supabaseAnonKey`, `anon_key`, `publishable` and `service_role` are dropped with the rest, whatever runs into them
 * (`publicAnonKey`). lib/support/envelope.ts carries every name here (tests/supportEnvelope.test.ts).
 */
export const SECRET_KEY_NAME_RE =
    /secret|passw(or)?d|api[_-]?key|webhook|credential|private[_-]?key|access[_-]?token|client[_-]?secret|bot[_-]?token|signing[_-]?key|seal[_-]?key|encryption[_-]?key|vapid[_-]?private|supabase[_-]?url|anon[_-]?key|publishable|service[_-]?role/i;

/**
 * A Supabase API key by its own shape, whatever it is stored under: the publishable or the secret prefix, then at least 20 key
 * characters, and nothing else in the value but surrounding space. A member's own words that merely start with the prefix
 * ("sb_secret_ keys never leave the server") are words, not a key, and read back whole.
 */
export const SUPABASE_KEY_VALUE_RE = /^\s*sb_(?:publishable|secret)_[A-Za-z0-9_-]{20,}\s*$/i;

/**
 * Delete every secret-named STRING value from `obj`, and every string that IS a Supabase key, recursing into nested
 * plain objects. Mutates in place.
 *
 * STRING VALUES ONLY, so it can never touch the state arrays or the `*Config` objects
 * (users, operations, discordConfig, …) — only scalar secret-named settings.
 *
 * ARRAYS keep their keys on purpose: the big row collections are shaped by their mappers, never carry secret-named
 * *keys*, and a name rule there would risk stripping a legitimately-named column. Only the value rule reaches into
 * them, and it blanks rather than deletes (blankSupabaseKeys).
 *
 * DEPTH-BOUNDED as a pathological-nesting and cycle guard; settings blobs are shallow.
 */
export function scrubSecretishKeys(obj: Record<string, any>, depth = 0, maxDepth = 6): void {
    for (const k of Object.keys(obj)) {
        const v = obj[k];
        if (typeof v === 'string') {
            if (!SECRET_KEY_NAME_RE.test(k) && !SUPABASE_KEY_VALUE_RE.test(v)) continue;
            if (Array.isArray(obj)) obj[Number(k)] = ''; // an exported settings row whose value is a list keeps its length
            else delete obj[k];
        } else if (v && typeof v === 'object' && depth < maxDepth) {
            if (Array.isArray(v)) blankSupabaseKeys(v, depth + 1, maxDepth);
            else scrubSecretishKeys(v, depth + 1, maxDepth);
        }
    }
}

/**
 * The value rule inside an array: a string that is a Supabase key becomes ''. Blanked, not deleted, so a row keeps its
 * shape and a member's own words that start like a key cannot break the screen that draws them.
 */
function blankSupabaseKeys(node: any, depth: number, maxDepth: number): void {
    for (const k in node) {
        const v = node[k];
        if (typeof v === 'string') {
            if (SUPABASE_KEY_VALUE_RE.test(v)) node[k] = '';
        } else if (v && typeof v === 'object' && depth < maxDepth) {
            blankSupabaseKeys(v, depth + 1, maxDepth);
        }
    }
}
