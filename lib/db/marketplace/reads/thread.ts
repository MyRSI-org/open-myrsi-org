// =============================================================================
// `marketplace:thread`
// =============================================================================
// A contract's conversation, for its parties only (./contracts.ts partyContract: the ONE 404 for anyone else). Each
// message lives in its author's org (036), so the page reads both sides' orgs' halves of THIS contract and nothing else;
// a side whose org has left keeps its half until the orphan sweep. Oldest first, a keyset on the id, at most
// THREAD_PAGE_MAX. Every body travels marked (lib/marketplaceReads.ts MarkedText); an author is a face: a member of our
// org their id, a member of another org the guest label, never a name, an avatar or an id. Strict: a failed read throws.

import { supabase, handleSupabaseError } from '../../common.js';
import { markText, THREAD_PAGE_MAX, type ThreadPage } from '../../../marketplaceReads.js';
import { facesFor, faceKey, type TraderRef } from './traders.js';
import { partyContract, type ContractReadRow } from './contracts.js';

/** Every column the thread answers from. */
export const MESSAGE_COLS = 'id, contract_id, organization_id, author_id, body, created_at';

interface MessageRow {
    id: number;
    contract_id: string;
    organization_id: string;
    author_id: number | null;
    body: string;
    created_at: string;
}

export interface ThreadQuery {
    after?: number;
    limit?: number;
}

/** One page of a contract the caller's party check proved. Strict. */
export async function threadPageOf(organizationId: string, userId: number, row: ContractReadRow, query: ThreadQuery = {}): Promise<ThreadPage> {
    if (!organizationId) throw new Error('threadPageOf: organizationId is required');
    const limit = Math.min(Math.max(Math.trunc(query.limit ?? THREAD_PAGE_MAX), 1), THREAD_PAGE_MAX);
    const orgs = [...new Set([row.seller_org_id, row.buyer_org_id].filter((o): o is string => typeof o === 'string' && o !== ''))];
    let q = supabase.from('marketplace_contract_messages')
        .select(MESSAGE_COLS)
        .eq('contract_id', row.id)
        .in('organization_id', orgs);
    if (query.after !== undefined) q = q.gt('id', query.after);
    const { data, error } = await q.order('id', { ascending: true }).limit(limit);
    handleSupabaseError({ error, message: 'Failed to read the conversation' });
    const rows = ((data ?? []) as MessageRow[])
        .filter((m) => m.contract_id === row.id && orgs.includes(m.organization_id))
        .sort((a, b) => a.id - b.id);
    const refs: TraderRef[] = rows.map((m) => ({ orgId: m.organization_id, memberId: m.author_id, isOrg: false }));
    const faces = await facesFor(organizationId, refs);
    return {
        messages: rows.map((m, i) => {
            const author = faces.get(faceKey(refs[i]));
            if (!author) throw new Error('The conversation could not be read');
            return {
                id: m.id,
                author,
                mine: m.author_id === userId && m.organization_id === organizationId,
                body: markText(m.body),
                at: m.created_at,
            };
        }),
        next: rows.length >= limit ? rows[rows.length - 1].id : null,
    };
}

/** `marketplace:thread { contractId, after, limit }`: parties only, else the ONE 404. */
export async function readThread(organizationId: string, userId: number, contractId: unknown, query: ThreadQuery = {}): Promise<ThreadPage> {
    if (!organizationId) throw new Error('readThread: organizationId is required');
    const { row } = await partyContract(organizationId, userId, contractId);
    return threadPageOf(organizationId, userId, row, query);
}
