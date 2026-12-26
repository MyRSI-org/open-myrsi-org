// =============================================================================
// The guest labels of members of other orgs (lib/guestLabel.ts is the rule)
// =============================================================================
// A deliberate cross-org read: each person is read in THEIR OWN org (`.eq('organization_id', org)` on every query), and
// only the callsign (member_profiles) and the RSI handle (users) leave it, with the org's short code (facesOf). A member
// of the viewer's own org is never labelled here (the caller shows them as a member, MemberChip). Strict: every read
// pages its `.in()` lists (chunksOf) and a failed read throws, never a guessed label.

import { supabase, handleSupabaseError } from './common.js';
import { chunksOf } from './exactReads.js';
import { facesOf } from './alliances/reads/partners.js';
import { throughDoor, type ReadDoor } from './readPace.js';
import { guestLabelOf, type GuestLabel } from '../guestLabel.js';

/** A member of another org: their user id and the org they are read in. */
export interface GuestRef {
    userId: number;
    orgId: string;
}

interface HandleRow { id: number; rsi_handle: string | null }
interface CallsignRow { user_id: number; callsign: string | null }

/**
 * The label of each person, keyed by user id. Members of `viewerOrgId` are left out. A person with no row in the org
 * they are named in reads as the fallback handle with the org's code. One statement at a time, or together through a list's
 * `door`.
 */
export async function readGuestLabels(viewerOrgId: string, people: readonly GuestRef[], door?: ReadDoor): Promise<Map<number, GuestLabel>> {
    if (!viewerOrgId) throw new Error('readGuestLabels: organizationId is required');
    const byOrg = new Map<string, Set<number>>();
    for (const p of people) {
        if (!p.orgId || p.orgId === viewerOrgId || !Number.isSafeInteger(p.userId) || p.userId <= 0) continue;
        const ids = byOrg.get(p.orgId) ?? new Set<number>();
        ids.add(p.userId);
        byOrg.set(p.orgId, ids);
    }
    const out = new Map<number, GuestLabel>();
    if (byOrg.size === 0) return out;
    const readPeople = async () => {
        // Keyed by the org and the member: a row read for one org never labels a name under another.
        const handles = new Map<string, string | null>();
        const callsigns = new Map<string, string | null>();
        const chunks = [...byOrg].flatMap(([orgId, idSet]) => chunksOf([...idSet]).map((chunk) => ({ orgId, chunk })));
        await throughDoor<void>(door, chunks.flatMap(({ orgId, chunk }) => [
            async () => {
                const { data: users, error: userErr } = await supabase.from('users')
                    .select('id, rsi_handle').eq('organization_id', orgId).in('id', chunk).limit(chunk.length);
                handleSupabaseError({ error: userErr, message: 'Failed to read the traders' });
                for (const u of (users ?? []) as HandleRow[]) handles.set(`${orgId}:${u.id}`, u.rsi_handle);
            },
            async () => {
                const { data: profiles, error: profileErr } = await supabase.from('member_profiles')
                    .select('user_id, callsign').eq('organization_id', orgId).in('user_id', chunk).limit(chunk.length);
                handleSupabaseError({ error: profileErr, message: 'Failed to read the traders' });
                for (const p of (profiles ?? []) as CallsignRow[]) callsigns.set(`${orgId}:${p.user_id}`, p.callsign);
            },
        ]));
        return { handles, callsigns };
    };
    // Without a door, in a row: the faces, then the people.
    const facesRead = facesOf([...byOrg.keys()], door);
    const [faces, { handles, callsigns }] = door ? await Promise.all([facesRead, readPeople()]) : [await facesRead, await readPeople()];
    for (const [orgId, idSet] of byOrg) {
        const code = faces.get(orgId)?.code ?? '';
        for (const id of idSet) out.set(id, guestLabelOf({ callsign: callsigns.get(`${orgId}:${id}`), rsiHandle: handles.get(`${orgId}:${id}`) }, code));
    }
    return out;
}
