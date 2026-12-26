// How this server is doing, for whoever runs it: its database, its scheduled jobs, the services it talks to, its errors and its version.
import { mustBeAdmin } from './adminRole.js';
import { testOf } from './connectionKeys.js';
import { projectCronHealth } from './db/platform.js';
import { serverKey, THE_ORG_ID } from './installation.js';
import { openToVisitorsWords } from './openToVisitors.js';
import { leakedKeyWords, openCookieWords } from './envGuard.js';
import { assessSessionSecret } from './sessionSecretPolicy.js';
import { errorsSinceStart, log as baseLog } from './log.js';
import { supabase } from './supabaseServer.js';
import { APP_VERSION } from './version.js';

const log = baseLog.child({ module: 'serverHealth' });

/** `off`: not set up, which is a choice and no fault. `unknown`: it could not be told. */
export type HealthState = 'ok' | 'bad' | 'off' | 'unknown';
export interface HealthLine { id: 'version' | 'database' | 'jobs' | 'encryption' | 'session' | 'cookies' | 'browserKey' | 'visitors' | 'discord' | 'livekit' | 'starcomms' | 'errors'; state: HealthState; words: string }

const SLOW_MS = 1_000;
async function database(): Promise<HealthLine> {
    const from = Date.now();
    const { error } = await supabase.from('organizations').select('id').eq('id', THE_ORG_ID).maybeSingle();
    const took = Date.now() - from;
    if (error) return { id: 'database', state: 'bad', words: 'The database is not answering.' };
    return { id: 'database', state: 'ok', words: took > SLOW_MS ? `Answering, but slowly: ${took} ms.` : `Answering in ${took} ms.` };
}

async function version(): Promise<HealthLine> {
    const { data, error } = await supabase.from('settings').select('value').eq('organization_id', THE_ORG_ID).eq('key', 'schema_version').maybeSingle();
    const db: unknown = data?.value;
    const running = `MyRSI build ${APP_VERSION}.`;
    if (error || typeof db !== 'string') return { id: 'version', state: 'unknown', words: `${running} The version of the database could not be read.` };
    return { id: 'version', state: 'ok', words: `${running} Database ${db.replace(/-open$/, '')}.` };
}

async function jobs(): Promise<HealthLine> {
    const { data, error } = await supabase.from('cron_locks').select('job_name, locked_at, locked_until, updated_at, worker_id').order('job_name', { ascending: true }).limit(500);
    if (error) return { id: 'jobs', state: 'unknown', words: 'The scheduled jobs could not be checked.' };
    const late = projectCronHealth(data ?? [], Date.now(), process.uptime()).filter((j) => j.overdue);
    if (late.length === 0) return { id: 'jobs', state: 'ok', words: 'All running on time.' };
    return { id: 'jobs', state: 'bad', words: `Late: ${late.slice(0, 3).map((j) => j.label).join(', ')}${late.length > 3 ? ` and ${late.length - 3} more` : ''}. Check the server's log.` };
}

async function service(id: 'discord' | 'livekit' | 'starcomms'): Promise<HealthLine> {
    const t = await testOf(id);
    return { id, state: t.off ? 'off' : t.ok ? 'ok' : 'bad', words: t.words };
}

function errors(): HealthLine {
    const { count, lastAt } = errorsSinceStart();
    if (count === 0) return { id: 'errors', state: 'ok', words: 'None since the server started.' };
    return { id: 'errors', state: 'bad', words: `${count} since the server started, the last at ${new Date(lastAt ?? 0).toISOString().slice(0, 16).replace('T', ' ')} UTC. The server's log says what they were.` };
}

const encryption = (): HealthLine => (serverKey('SECRETS_ENCRYPTION_KEY')
    ? { id: 'encryption', state: 'ok', words: 'Saved keys are encrypted.' }
    : { id: 'encryption', state: 'bad', words: "SECRETS_ENCRYPTION_KEY is not set in the server's settings, so no key can be saved." });

/** Whoever guesses this key can make themselves an admin's session. */
function session(): HealthLine {
    const { refuse, warn } = assessSessionSecret(process.env);
    if (refuse.length + warn.length === 0) return { id: 'session', state: 'ok', words: 'The key that signs the sessions is long enough and looks random.' };
    return { id: 'session', state: 'bad', words: `JWT_SECRET is ${[...refuse, ...warn].join(', and ')}. Whoever guesses it can sign in as an admin. Make a new one with \`openssl rand -hex 32\`, put it in the server's settings and restart. Everyone signs in again.` };
}
/** Only told when there is something to do. */
const whenWrong = (id: 'cookies' | 'browserKey' | 'visitors', words: string | null): HealthLine | null => (words === null ? null : { id, state: 'bad', words });

/** One line each. A part that throws is told as unknown, and never takes the others with it. */
export async function serverHealth(userId: number): Promise<{ checkedAt: string; lines: HealthLine[] }> {
    await mustBeAdmin(userId, 'server_health.denied');
    const parts: Array<[HealthLine['id'], () => Promise<HealthLine | null> | HealthLine | null]> = [
        ['database', database], ['jobs', jobs], ['errors', errors], ['encryption', encryption], ['session', session],
        ['visitors', async () => whenWrong('visitors', await openToVisitorsWords())],
        ['browserKey', () => whenWrong('browserKey', leakedKeyWords())], ['cookies', () => whenWrong('cookies', openCookieWords())], ['discord', () => service('discord')], ['livekit', () => service('livekit')],
        ['starcomms', () => service('starcomms')], ['version', version],
    ];
    const lines = await Promise.all(parts.map(async ([id, read]): Promise<HealthLine | null> => {
        try { return await read(); } catch (e) { log.warn('a part of the health check failed', { part: id, err: e }); return { id, state: 'unknown', words: 'This could not be checked.' }; }
    }));
    return { checkedAt: new Date().toISOString(), lines: lines.filter((l) => l !== null) };
}
