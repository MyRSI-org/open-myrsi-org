// Who may upgrade the database: a live member on the system Admin role, as the tables stand, who has just proved it with Discord.
// It reads 15.x's tables and v16's alike, so it filters by nothing 15.x does not have.
import { supabase } from '../supabaseServer.js';
import { withFastFailReads } from '../fastFailReads.js';
import { withServerKeys } from '../installation.js';
import { decryptConfigSecrets } from '../crypto.js';
import { placeSystemRoleSlots } from '../clientRolePlacement.js';
import { log as baseLog } from '../log.js';
import { isMissingTable } from './probe.js';

const log = baseLog.child({ module: 'setup.who' });
const PATIENCE_MS = 10_000;
const API = 'https://discord.com/api/v10';

export interface Admin { userId: number; name: string }
/** Something could not be read or reached: neither a yes nor a no. The words are for the page. */
export class CouldNotTell extends Error {}
const DATABASE_SILENT = 'The database did not answer. Try again in a minute.';

interface DiscordKeys { clientId: string; clientSecret: string }
/** The keys 15.x signs in with: the server's own settings first, then the saved ones. Null when there are none to use. */
export async function discordKeys(): Promise<DiscordKeys | null> {
    let saved: Record<string, unknown> = {};
    try {
        const { data } = await withFastFailReads(async () => supabase.from('settings').select('value').eq('key', 'discordConfig').limit(1).abortSignal(AbortSignal.timeout(PATIENCE_MS)));
        const v: unknown = data?.[0]?.value;
        if (v !== null && typeof v === 'object') saved = decryptConfigSecrets('discordConfig', v) as Record<string, unknown>;
    } catch {
        // Saved keys that cannot be opened are no keys; the server's own still count.
    }
    const { clientId, clientSecret } = withServerKeys<{ clientId?: unknown; clientSecret?: unknown }>('discordConfig', saved, true);
    return typeof clientId === 'string' && clientId.trim() && typeof clientSecret === 'string' && clientSecret.trim()
        ? { clientId: clientId.trim(), clientSecret: clientSecret.trim() } : null;
}

export function discordSignInAddress(clientId: string, redirect: string, state: string): string {
    const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: 'identify', state });
    return `https://discord.com/oauth2/authorize?${q.toString()}`;
}

/** The Discord account a sign-in proves. Its access token is used once and kept nowhere. */
export async function discordAccount(code: string, redirect: string): Promise<string> {
    const keys = await discordKeys();
    if (!keys) throw new CouldNotTell("Discord sign-in is not set up on this server. Use the code in your server's console.");
    let answer: Response;
    try {
        answer = await fetch(`${API}/oauth2/token`, {
            method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(PATIENCE_MS), redirect: 'error',
            body: new URLSearchParams({ client_id: keys.clientId, client_secret: keys.clientSecret, grant_type: 'authorization_code', code, redirect_uri: redirect }).toString(),
        });
    } catch {
        throw new CouldNotTell('Discord did not answer. Try again in a minute.');
    }
    const body = await answer.json().catch(() => null) as { access_token?: unknown; error?: unknown } | null;
    if (!answer.ok || typeof body?.access_token !== 'string') {
        const error = typeof body?.error === 'string' ? body.error : '';
        log.warn('a setup sign-in was turned down by Discord', { status: answer.status, error: /^[a-z_]{1,40}$/.test(error) ? error : null });
        if (error === 'invalid_client') throw new CouldNotTell("Discord did not accept this server's keys. Check DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET, or use the code in your server's console.");
        throw new CouldNotTell(`Discord did not finish the sign-in. Try once more. If it happens again, check that ${redirect} is one of the redirect addresses of your Discord app, or use the code in your server's console.`);
    }
    try {
        const me = await fetch(`${API}/users/@me`, { headers: { Authorization: `Bearer ${body.access_token}` }, signal: AbortSignal.timeout(PATIENCE_MS), redirect: 'error' });
        const user = me.ok ? await me.json() as { id?: unknown } : null;
        if (typeof user?.id === 'string' && /^\d{5,25}$/.test(user.id)) return user.id;
    } catch {
        // Told below.
    }
    throw new CouldNotTell('Discord did not answer. Try again in a minute.');
}

type UserRow = { id: number; name: string | null; role_id: number | null; discord_id: string | null; deleted_at: string | null };

/** The live member on the system Admin role with this Discord account or this id; null for anybody else. A read that failed throws. */
export async function activeAdmin(by: { discordId: string } | { userId: number }): Promise<Admin | null> {
    try {
        return await withFastFailReads(async () => {
            const wait = () => AbortSignal.timeout(PATIENCE_MS);
            const ask = supabase.from('users').select('id, name, role_id, discord_id, deleted_at').is('deleted_at', null);
            const users = await ('discordId' in by ? ask.eq('discord_id', by.discordId) : ask.eq('id', by.userId)).limit(2).abortSignal(wait());
            if (users.error) throw new CouldNotTell(DATABASE_SILENT);
            const rows = (users.data ?? []) as unknown as UserRow[];
            if (rows.length !== 1) return null;
            const user = rows[0];

            const roles = await supabase.from('roles').select('id, name, is_system').order('id', { ascending: true }).limit(500).abortSignal(wait());
            if (roles.error || !Array.isArray(roles.data)) throw new CouldNotTell(DATABASE_SILENT);
            const slot = placeSystemRoleSlots(roles.data).admin;
            // The app's own placing, and only a role the seed marked: a role an organisation made is no authority, whatever it is called.
            if (!slot || roles.data.find((r) => r.id === slot.id)?.is_system !== true || user.role_id !== slot.id) return null;

            // Later 15.x versions can ban a member and leave the account. A database without the table has no bans.
            for (const [column, value] of [['user_id', user.id], ['discord_id', user.discord_id]] as const) {
                if (value === null) continue;
                const bans = await supabase.from('organization_bans').select('expires_at').eq(column, value as never).is('lifted_at', null).limit(20).abortSignal(wait());
                if (bans.error && !isMissingTable(bans.error.code)) throw new CouldNotTell(DATABASE_SILENT);
                if ((bans.data ?? []).some((b) => b.expires_at === null || Date.parse(b.expires_at) > Date.now())) return null;
            }
            return { userId: user.id, name: user.name ?? 'Admin' };
        });
    } catch (e) {
        if (e instanceof CouldNotTell) throw e;
        throw new CouldNotTell(DATABASE_SILENT);
    }
}
