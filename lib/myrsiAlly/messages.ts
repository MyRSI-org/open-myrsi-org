// Messages with an org on myrsi.org, and our own notes about it, which are never sent. A message is plain text on both sides. It goes out
// under the org's name; which member wrote it is shown here alone.
import { ALLY_LIMITS } from '../allyLink.js';
import { PARTNER_GONE_WORDS } from '../link/store.js';
import { partnerIdOf } from '../link/partners.js';
import { nameFrom } from '../link/names.js';
import { shownPeople } from '../link/people.js';
import { permissionSatisfied } from '../permissionImplications.js';
import type { LinkViewer } from '../link/guest.js';
import type { KindModules } from './kind.js';
import { settleMessages, tellMessage } from './notices.js';
import { ourName, wordsFrom } from './pairs.js';
import { ORG, allyRow, handleSupabaseError, markAlly, partnersChanged, refuse, supabase, type AllyRow } from './store.js';
import type { AllyMessage, AllyNote } from './types.js';

const messages = () => supabase.from('myrsi_ally_messages');
const notes = () => supabase.from('alliance_peer_notes');
/** An org without a name in Branding. */
const UNNAMED_ORG = 'Self-hosted org';
/** Newest first on the page; older ones stay in the database. */
const SHOWN = 200;
export const NOTE_CHARS = 2_000;

// ── How many ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const A_MINUTE = 5, A_DAY = 200, DAY_MS = 86_400_000;
/** Of theirs as many, but over this many days: what waited for us while we were away comes all at once, and there is no saying no to a part of it. */
const THEIR_DAYS = 30;
async function since(peerId: string, ours: boolean, ms: number): Promise<number> {
    const { count, error } = await messages().select('id', { count: 'exact', head: true }).eq('organization_id', ORG).eq('peer_id', peerId).eq('ours', ours).gte('said_at', new Date(Date.now() - ms).toISOString());
    if (error || typeof count !== 'number') throw new Error('The messages could not be counted.');
    return count;
}

export const SAY_KINDS: KindModules<'say'> = {
    say: {
        async file(ally, item) {
            const body = wordsFrom(item.text, ALLY_LIMITS.sayChars);
            if (ally?.status !== 'Active' || body === '') return;
            // Past this nothing is kept
            if (await since(ally.id, false, THEIR_DAYS * DAY_MS) >= THEIR_DAYS * A_DAY) return;
            // Dated by its arrival, the column's own default: what they say of the time would slip past the count
            const { data, error } = await messages().upsert({ peer_id: ally.id, id: item.id, organization_id: ORG, ours: false, by_name: nameFrom(item.by, ALLY_LIMITS.nameChars) || ally.label, body },
                { onConflict: 'peer_id,id', ignoreDuplicates: true }).select('id');
            handleSupabaseError({ error, message: 'A message was not stored' });
            if ((data ?? []).length === 0) return;
            partnersChanged();
            // One notice until somebody has read them
            const { count } = await messages().select('id', { count: 'exact', head: true }).eq('organization_id', ORG).eq('peer_id', ally.id).eq('ours', false).is('read_at', null);
            if (count === 1) await tellMessage(ally.id);
        },
        async collect(ally, mark) {
            const { data, error } = await messages().select('id, body, said_at').eq('organization_id', ORG).eq('peer_id', ally.id).eq('id', mark.ref).eq('ours', true).maybeSingle();
            handleSupabaseError({ error, message: 'A message could not be read' });
            return data ? { id: String(data.id), by: await ourName() || UNNAMED_ORG, text: String(data.body), at: Date.parse(String(data.said_at)) } : 'drop';
        },
    },
};

// ── The page ───────────────────────────────────────────────────────────────────────────────────────────────────────────

async function ally(rawId: unknown): Promise<AllyRow> {
    const id = partnerIdOf(rawId);
    const row = await allyRow(id);
    if (!row) throw refuse(PARTNER_GONE_WORDS, 'authz.partner.denied', { partnerId: id }, 404);
    return row;
}
const memberOf = (v: LinkViewer): number => {
    if (typeof v.id !== 'number') throw refuse('Only members can write.', 'authz.permission_denied', {}, 403);
    return v.id;
};

export async function readTalk(rawId: unknown, viewer: LinkViewer): Promise<{ messages: AllyMessage[]; notes: AllyNote[] }> {
    if (!permissionSatisfied(viewer.permissions as string[] | undefined, 'alliance:manage')) throw refuse('Your role may not read these messages.', 'authz.permission_denied', { userId: viewer.id ?? null }, 403);
    const { id } = await ally(rawId);
    const [said, noted] = await Promise.all([
        messages().select('id, ours, by_name, body, said_at, sent_at, refused').eq('organization_id', ORG).eq('peer_id', id).order('said_at', { ascending: false }).order('id', { ascending: false }).limit(SHOWN),
        notes().select('id, user_id, body, created_at, user:users!alliance_peer_notes_user_id_fkey(name)').eq('organization_id', ORG).eq('peer_id', id).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(SHOWN),
    ]);
    handleSupabaseError({ error: said.error ?? noted.error, message: 'The messages could not be read' });
    type Said = { id: string; ours: boolean; by_name: string; body: string; said_at: string; sent_at: string | null; refused: string | null };
    type Noted = { id: number; user_id: number | null; body: string; created_at: string; user: { name: string } | Array<{ name: string }> | null };
    return {
        messages: ((said.data ?? []) as Said[]).map((m) => ({ id: m.id, ours: m.ours, by: m.by_name, body: m.body, at: m.said_at, sent: !m.ours ? null : m.refused ? 'refused' : m.sent_at ? 'yes' : 'waiting' })),
        notes: ((noted.data ?? []) as unknown as Noted[]).map((n) => ({ id: n.id, by: (Array.isArray(n.user) ? n.user[0] : n.user)?.name ?? 'Former member', body: n.body, at: n.created_at, mine: n.user_id === viewer.id })),
    };
}
/** Unread messages of every ally, by partner. */
export async function unreadOf(ids: readonly string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (ids.length === 0) return out;
    const { data, error } = await messages().select('peer_id').eq('organization_id', ORG).eq('ours', false).is('read_at', null).in('peer_id', [...ids]).limit(1000);
    handleSupabaseError({ error, message: 'The messages could not be counted' });
    for (const m of data ?? []) out.set(String(m.peer_id), (out.get(String(m.peer_id)) ?? 0) + 1);
    return out;
}

export async function sayTo(rawId: unknown, raw: unknown, viewer: LinkViewer): Promise<void> {
    const userId = memberOf(viewer);
    const body = wordsFrom(raw, ALLY_LIMITS.sayChars);
    if (body === '') throw refuse('Write a message first.');
    const row = await ally(rawId);
    if (row.status !== 'Active') throw refuse('This alliance is not active.', 'link.refused', { partnerId: row.id }, 409);
    if (await since(row.id, true, 60_000) >= A_MINUTE || await since(row.id, true, DAY_MS) >= A_DAY) throw refuse('Too many messages. Wait a while.', 'link.refused', { partnerId: row.id }, 429);
    // Named as our people are named to every partner, and nobody who may not be
    const who = (await shownPeople([userId])).get(userId);
    if (!who) throw refuse('Only members can write.', 'authz.permission_denied', {}, 403);
    const { data, error } = await messages().insert({ peer_id: row.id, organization_id: ORG, ours: true, by_name: who.label.slice(0, ALLY_LIMITS.nameChars), user_id: userId, body }).select('id').single();
    handleSupabaseError({ error, message: 'The message was not saved' });
    const id = String((data as { id: string }).id);
    // It ended at this very moment: nobody would ever read it
    if (!await markAlly(row.id, 'say', id)) {
        await messages().delete().eq('organization_id', ORG).eq('peer_id', row.id).eq('id', id);
        throw refuse('This alliance is not active.', 'link.refused', { partnerId: row.id }, 409);
    }
    partnersChanged();
}
export async function markRead(rawId: unknown, viewer: LinkViewer): Promise<void> {
    const { id } = await ally(rawId);
    const { data, error } = await messages().update({ read_at: new Date().toISOString() }).eq('organization_id', ORG).eq('peer_id', id).eq('ours', false).is('read_at', null).select('id');
    handleSupabaseError({ error, message: 'The messages were not marked as read' });
    if ((data ?? []).length === 0) return;
    await settleMessages(id, memberOf(viewer));
    partnersChanged();
}

export async function addNote(rawId: unknown, raw: unknown, viewer: LinkViewer): Promise<void> {
    const userId = memberOf(viewer);
    const body = wordsFrom(raw, NOTE_CHARS);
    if (body === '') throw refuse('Write a note first.');
    const { id } = await ally(rawId);
    const { error } = await notes().insert({ organization_id: ORG, peer_id: id, user_id: userId, body });
    handleSupabaseError({ error, message: 'The note was not saved' });
}
export async function dropNote(rawId: unknown, noteId: unknown): Promise<void> {
    const { id } = await ally(rawId);
    if (typeof noteId !== 'number' || !Number.isSafeInteger(noteId)) throw refuse('That note is no longer here.', 'authz.not_found.denied', { partnerId: id }, 404);
    const { data, error } = await notes().delete().eq('organization_id', ORG).eq('peer_id', id).eq('id', noteId).select('id');
    handleSupabaseError({ error, message: 'The note was not deleted' });
    if ((data ?? []).length === 0) throw refuse('That note is no longer here.', 'authz.not_found.denied', { partnerId: id }, 404);
}
