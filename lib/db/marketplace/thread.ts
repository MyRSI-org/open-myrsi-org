// =============================================================================
// `marketplace:post_message`
// =============================================================================
// A party writes on its contract's conversation. Who may: the contract page's own standing rule (./reads/contracts.ts
// partyContract: their member side, or an org side they may act for), so a stranger, another org's member and a Client who
// is not a party get the ONE 404 a missing contract gets, and nothing is written. The body is asked first, before anything
// is read: 1 to MESSAGE_BODY_MAX characters once trimmed, refused in words past it (never cut). An ended contract
// (completed, cancelled) takes no more messages; a report is the way on from there. The message lives in its author's org
// (036's party guard holds the org to a side), the reply travels marked, and the other side is told through notify() with
// the fixed words and the module's link (notices.ts tellMessage: one row per message, the bell folds them within the hour,
// the author never told). Live work: it runs while Marketplace is off (api/services.ts MARKETPLACE_LIVE_WORK_ACTIONS).

import { supabase, handleSupabaseError } from '../common.js';
import { MESSAGE_BODY_MAX } from '../../marketplace.js';
import { markText, type ThreadMessage } from '../../marketplaceReads.js';
import { marketplaceRefusal } from './sides.js';
import { partyContract } from './reads/contracts.js';
import { MESSAGE_COLS } from './reads/thread.js';
import { tellMessage } from './notices.js';

/** The statuses whose conversation is open: an offer and live work. */
export const CONVERSATION_OPEN: ReadonlySet<string> = new Set(['proposed', 'accepted', 'in_progress', 'delivered']);

interface WrittenMessage {
    id: number;
    contract_id: string;
    organization_id: string;
    author_id: number | null;
    body: string;
    created_at: string;
}

/** `marketplace:post_message { contractId, body }`: a party's message on its contract. Returns it as the thread reads it. */
export async function postMessage(organizationId: string, userId: number, contractId: unknown, body: unknown): Promise<ThreadMessage> {
    if (!organizationId) throw new Error('postMessage: organizationId is required');
    const text = typeof body === 'string' ? body.trim() : '';
    if (text === '') throw marketplaceRefusal(organizationId, 'MESSAGE_EMPTY', { userId });
    if (text.length > MESSAGE_BODY_MAX) throw marketplaceRefusal(organizationId, 'MESSAGE_TOO_LONG', { userId });

    const { row, standing } = await partyContract(organizationId, userId, contractId);
    if (!CONVERSATION_OPEN.has(row.status)) throw marketplaceRefusal(organizationId, 'CONVERSATION_CLOSED', { contractId: row.id, userId });

    const { data, error } = await supabase.from('marketplace_contract_messages')
        .insert({ contract_id: row.id, organization_id: organizationId, author_id: userId, body: text })
        .select(MESSAGE_COLS)
        .single();
    handleSupabaseError({ error, message: 'Failed to send the message' });
    const written = data as unknown as WrittenMessage | null;
    if (!written) throw new Error('Failed to send the message');

    // The other side, never the author; a notice never fails the message.
    await tellMessage(row, { userId, organizationId }, standing.side);

    return {
        id: written.id,
        author: { kind: 'member', memberId: userId },
        mine: true,
        body: markText(written.body),
        at: written.created_at,
    };
}
