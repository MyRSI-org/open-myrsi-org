// One member's live seats (`gov_member_seats`), for the member record's Posts held. A seat is live by liveSeatFilter's
// rule (not ended, its recorded term not passed), and only in a LIVE office (not abolished, nor in an abolished
// branch): a seat past its term or in an abolished office is not a post held. It names no more than the Overview's
// structure already shows every gov:view holder (who sits where), so it carries the same gate; the member is asserted
// in the caller's org first (ONE null, the subset's 404, for anyone who is not).
import { supabase } from '../../common.js';
import { liveSeatFilter } from '../internal.js';
import type { GovMemberSeats } from '../../../governmentReads.js';
import { oneOf, readOfficeRefs, rowsOf } from './common.js';

/** A member holds a handful of seats; more than this is refused rather than trusted (seatAuthority's bound). */
const MEMBER_SEAT_CAP = 100;

interface SeatRow { id: number; position_id: number; started_at: string; term_ends_at: string | null }

/** `gov_member_seats`: the member's live seats in live offices, oldest first, or null (not a member of this org). */
export async function readMemberSeats(organizationId: string, memberId: number): Promise<GovMemberSeats | null> {
    if (!organizationId) throw new Error('readMemberSeats: organizationId is required');
    if (!Number.isSafeInteger(memberId) || memberId <= 0) return null;
    const member = oneOf<{ id: number }>(await supabase.from('users')
        .select('id')
        .eq('id', memberId)
        .eq('organization_id', organizationId)
        .maybeSingle(), 'the member');
    if (!member) return null;

    const nowIso = new Date().toISOString();
    const seats = rowsOf<SeatRow>(await liveSeatFilter(supabase.from('government_position_holders')
        .select('id, position_id, started_at, term_ends_at')
        .eq('organization_id', organizationId).eq('user_id', member.id)
        .order('started_at', { ascending: true }).order('id', { ascending: true })
        .limit(MEMBER_SEAT_CAP), nowIso), "the member's seats");
    if (seats.length >= MEMBER_SEAT_CAP) throw new Error('member seats: too many seats to read whole');

    const offices = await readOfficeRefs(organizationId, seats.map((s) => s.position_id));
    const officeBranch = new Map<number, number | null>();
    const ids = [...offices.keys()];
    if (ids.length > 0) {
        for (const r of rowsOf<{ id: number; branch_id: number | null }>(await supabase.from('government_positions')
            .select('id, branch_id')
            .eq('organization_id', organizationId)
            .in('id', ids)
            .order('id', { ascending: true })
            .limit(ids.length), "the seats' offices")) officeBranch.set(r.id, r.branch_id ?? null);
    }
    const branchIds = [...new Set([...officeBranch.values()].filter((b): b is number => typeof b === 'number'))];
    const branches = new Map<number, { name: string | null; archived_at: string | null }>();
    if (branchIds.length > 0) {
        for (const b of rowsOf<{ id: number; name: string | null; archived_at: string | null }>(await supabase.from('government_branches')
            .select('id, name, archived_at')
            .eq('organization_id', organizationId)
            .in('id', branchIds)
            .order('id', { ascending: true })
            .limit(branchIds.length), "the seats' branches")) branches.set(b.id, b);
    }

    const out: GovMemberSeats['seats'] = [];
    for (const s of seats) {
        const office = offices.get(s.position_id);
        if (!office || office.archived_at != null) continue;
        const branchId = officeBranch.get(s.position_id) ?? null;
        const branch = branchId == null ? null : branches.get(branchId);
        // An office in an abolished (or unreadable) branch seats nobody.
        if (branchId != null && (!branch || branch.archived_at != null)) continue;
        out.push({
            holderId: s.id,
            office: { id: office.id, name: office.name ?? '', abolished: false },
            branchName: branch?.name ?? null,
            startedAt: s.started_at,
            termEndsAt: s.term_ends_at ?? null,
        });
    }
    return { seats: out };
}
