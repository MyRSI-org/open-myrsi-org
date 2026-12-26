// The Marketplace contracts this member is a party to, gated as the list is (marketplace:contracts; marketplace:contract,
// never a Client), its two scopes in SQL (their own member side, and the org's side when they may act for the org); never
// another party's contract. Matches the title and the reference; never the terms or the thread. Opens the contract.

import { CONTRACT_SEARCH_COLUMNS, searchContractRows, type ContractReadRow } from '../../marketplace/reads/contracts.js';
import { contractRef } from '../../../marketplace.js';
import { hitOf } from '../text.js';
import type { SearchAdapter } from '../registry.js';
import type { SearchHit, SearchRecord } from '../../../search/kinds.js';

const KIND_WORDS: Readonly<Record<string, string>> = Object.freeze({ item: 'Goods', service: 'Service' });

/** A contract as the search draws it and the recents re-check names it. */
const contractRecordOf = (c: ContractReadRow): SearchRecord => ({
    kind: 'contract',
    id: c.id,
    title: c.title,
    sub: KIND_WORDS[c.kind] ?? '',
    link: `?view=marketplace&contract=${c.id}`,
    status: c.status,
    mono: contractRef(c.id),
});

export const contractAdapter: SearchAdapter = {
    kind: 'contract',
    mirrors: { action: 'marketplace:contracts' },
    dated: true,
    // `@` is a member party of ours, in SQL before the cut. The list draws one face, the counterparty's (contractRowsOf), so a
    // member is matched only as the counterparty or as the viewer, never as an org side's acting member.
    involves: true,
    // Whether they may act for the org, then the rows.
    statements: 1,
    // A getter: the module's list is read when asked, never at load (a test that mocks the module loads this file too).
    get matches() { return CONTRACT_SEARCH_COLUMNS; },
    async read({ organizationId, viewer, words, since, before, involves, cap }) {
        if (since !== null || before !== null) throw new Error('contract: `since:` and `before:` are narrowed on the row\'s date in run.ts');
        const found = await searchContractRows(organizationId, viewer.id, { words, partyId: involves }, cap + 1);
        const rows: SearchHit[] = [];
        for (const c of found.slice(0, cap)) {
            const ref = contractRef(c.id);
            const hit = hitOf(words, { exact: [ref], names: [ref, c.title], body: [] }, { ...contractRecordOf(c), at: c.proposed_at ?? null, mine: false });
            if (hit) rows.push(hit);
        }
        return { rows, more: found.length > cap, state: 'server' };
    },
    // The same scopes by id.
    recheck: {
        statements: 1,
        async read({ organizationId, viewer, ids }) {
            return (await searchContractRows(organizationId, viewer.id, { ids }, ids.length)).map(contractRecordOf);
        },
    },
};
