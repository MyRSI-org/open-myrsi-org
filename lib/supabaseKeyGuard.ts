// What kind of Supabase key a value is, told from its shape. 15.x sent SUPABASE_ANON_KEY to every visitor, so a secret key that was
// put there by mistake is known to anybody who looked, and it stays good after the upgrade until it is deleted in Supabase
// (lib/envGuard.ts says so at start, lib/serverHealth.ts in the console).

export type SupabaseKeyProblem =
    | 'missing'
    | 'same as SUPABASE_SERVICE_ROLE_KEY'
    | 'is a secret key (sb_secret_)'
    | 'is a JWT whose role claim is not "anon"'
    | 'is not a recognised publishable key format';

/** The `role` of a three-part JWT, or null when the value is none. The signature is not checked: the question is which kind of key it is. */
function jwtRoleClaim(token: string): string | null {
    const parts = token.split('.');
    if (parts.length !== 3 || parts.some((p) => !/^[A-Za-z0-9_-]+$/.test(p))) return null;
    try {
        const payload: unknown = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
        const role = (payload as { role?: unknown }).role;
        return typeof role === 'string' ? role : null;
    } catch {
        return null;
    }
}

/** Why this is not a key for a browser, or null when it is one. Fixed words only: the key is never repeated, so they may be logged. */
export function supabaseKeyProblem(anonKey: string | null | undefined, serviceRoleKey: string | null | undefined): SupabaseKeyProblem | null {
    const key = typeof anonKey === 'string' ? anonKey.trim() : '';
    if (!key) return 'missing';
    // First, whatever it looks like: the server's own key is a secret in every format.
    const service = typeof serviceRoleKey === 'string' ? serviceRoleKey.trim() : '';
    if (service && key === service) return 'same as SUPABASE_SERVICE_ROLE_KEY';
    if (key.startsWith('sb_secret_')) return 'is a secret key (sb_secret_)';
    if (key.startsWith('sb_publishable_')) return null;
    const role = jwtRoleClaim(key);
    if (role === 'anon') return null;
    return role !== null ? 'is a JWT whose role claim is not "anon"' : 'is not a recognised publishable key format';
}

// A Record over the union: a new problem does not compile until somebody says which side it is on.
const SECRET_KEY_PROBLEMS: Readonly<Record<SupabaseKeyProblem, boolean>> = {
    'missing': false,
    'same as SUPABASE_SERVICE_ROLE_KEY': true,
    'is a secret key (sb_secret_)': true,
    'is a JWT whose role claim is not "anon"': true,
    'is not a recognised publishable key format': false,
};

/** Whether the problem says the value is a secret key. An example value or a typing mistake opens nothing. */
export function isSecretSupabaseKeyProblem(problem: SupabaseKeyProblem | null | undefined): boolean {
    return problem != null && SECRET_KEY_PROBLEMS[problem] === true;
}
