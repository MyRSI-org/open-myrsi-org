// What the server's own settings must hold before it starts. The rules are 15.8's: an upgrade must never need a new setting, and
// a setting that worked there works here. Only names and reasons are ever written to the log, never a value.
import { assessSessionSecret, guessable, SESSION_SECRET_FIX_HINT, tooWeakForNew } from './sessionSecretPolicy.js';
import { isSecretSupabaseKeyProblem, supabaseKeyProblem } from './supabaseKeyGuard.js';
import { cookiesGoUnprotected } from './installation.js';

type Env = Record<string, string | undefined>;

/** The hosted service's copy of its database. There is none here. */
export const isCloneEnv = (_env: Env = process.env): boolean => false;
export const assertEnvironmentIdentity = (_env: Env = process.env): void => {};

/** The fewest characters SECRETS_ENCRYPTION_KEY may hold, as in 15.8. */
export const MIN_SECRET_BYTES = 32;

/** Each reason production will not start, in words. Empty outside production. */
export const bootSecretsProblems = (env: Env = process.env): string[] => (env.NODE_ENV === 'production' ? unusable(env) : []);

function unusable(env: Env): string[] {
    const out = assessSessionSecret(env).refuse.map((why) => `JWT_SECRET is ${why}. ${SESSION_SECRET_FIX_HINT}`);
    const key = env.SECRETS_ENCRYPTION_KEY ?? '';
    if (!key) out.push('SECRETS_ENCRYPTION_KEY is not set. It protects the saved Discord, voice and AI keys. Set it to the value you used before, or for a new install make one with `openssl rand -hex 32`.');
    else if (key.length < MIN_SECRET_BYTES) out.push(`SECRETS_ENCRYPTION_KEY is shorter than ${MIN_SECRET_BYTES} characters. Use the full value from \`openssl rand -hex 32\`.`);
    return out;
}

/** Things worth fixing that do not stop the server. Outside production also what would stop it there. */
export function bootSecretsWarnings(env: Env = process.env): string[] {
    const key = env.SECRETS_ENCRYPTION_KEY ?? '';
    const out = [
        ...assessSessionSecret(env).warn.map((why) => `JWT_SECRET is ${why}. ${SESSION_SECRET_FIX_HINT}`),
        ...guessable(key).map((why) => `SECRETS_ENCRYPTION_KEY is ${why}. Make a new one with \`openssl rand -hex 32\` and follow docs/looking-after-it.md: Changing the encryption key, so the saved keys are not lost.`),
    ];
    return env.NODE_ENV === 'production' ? out : [...unusable(env), ...out];
}

export const NOT_PRODUCTION = 'NODE_ENV is not set to production, so this server runs without the checks that keep a real site safe. Set NODE_ENV=production if anybody but you uses it.';

/** The settings a new install has to change before anything is written, by name. An organisation that is already there is never asked. */
export const newInstallProblems = (env: Env = process.env): string[] =>
    env.NODE_ENV === 'production' ? ['JWT_SECRET', 'SECRETS_ENCRYPTION_KEY'].filter((name) => tooWeakForNew(env[name] ?? '')) : [];

/** 15.x sent this key to every visitor. When it is a secret one, whoever kept it can read and change the whole database. */
export const leakedKeyWords = (env: Env = process.env): string | null =>
    isSecretSupabaseKeyProblem(supabaseKeyProblem(env.SUPABASE_ANON_KEY, env.SUPABASE_SERVICE_ROLE_KEY))
        ? 'SUPABASE_ANON_KEY holds a secret key, and version 15 sent it to every visitor. Whoever kept it can read and change your whole database. Make a new secret key, put it in SUPABASE_SERVICE_ROLE_KEY, restart and check that the site works. Then, if the old key starts with sb_secret_, delete it. If it is the older service_role key (it starts with eyJ), turn off the legacy keys in Supabase: that is the only way to end it. Take SUPABASE_ANON_KEY out last. This line goes away then, but only ending the key in Supabase makes you safe.'
        : null;

/** Sign-in cookies that travel unprotected, or null. */
export const openCookieWords = (): string | null => (cookiesGoUnprotected()
    ? 'Sign-in cookies are not marked Secure, so somebody on the same network could take over a session. Give this site an https address and set APP_URL to it. If it has one already and SESSION_COOKIE_SECURE is 0, take that setting out.'
    : null);

/** Throws the first reason production will not start. */
export function assertBootSecrets(env: Env = process.env): void {
    const [problem] = bootSecretsProblems(env);
    if (problem) throw new Error(`Startup aborted: ${problem}`);
}
