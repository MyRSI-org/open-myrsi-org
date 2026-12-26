// Their reports stay, as a member who left; every owed row about a report of theirs still with the org resolves
// (`system:member_gone`), so no triager carries a badge for someone who is not here. Called where a member leaves: the departure
// (lib/db/departure.ts), the delete (deleteUser) and a permanent ban (createBan), each best-effort (logged; the leaving stands). A
// move to the Client role is not leaving: a Client still reports. Strict: a failed read throws (the site logs it).
import { supabase } from '../common.js';
import { resolveOwedReport } from './notices.js';

const PAGE = 500;
const MAX_PAGES = 20;

export async function supportMemberGone(organizationId: string, memberId: number): Promise<{ resolved: number }> {
    if (!organizationId) throw new Error('supportMemberGone: organizationId is required');
    if (!Number.isSafeInteger(memberId) || memberId <= 0) return { resolved: 0 };
    let resolved = 0;
    let after: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
        let q = supabase.from('support_reports')
            .select('id')
            .eq('organization_id', organizationId)
            .eq('reporter_id', memberId)
            .in('kind', ['bug', 'ask'])
            .eq('state', 'with_org');
        if (after !== null) q = q.gt('id', after);
        const { data, error } = await q.order('id', { ascending: true }).limit(PAGE);
        if (error) throw new Error(`supportMemberGone: the reports read failed (${error.code ?? 'unknown'})`);
        const ids = ((data ?? []) as Array<{ id: string }>).map((r) => r.id);
        for (const id of ids) resolved += await resolveOwedReport(organizationId, id, { by: 'system', reason: 'member_gone' });
        if (ids.length < PAGE) return { resolved };
        after = ids[ids.length - 1];
    }
    throw new Error('supportMemberGone: the reports did not end');
}
