// A partner by name or tag, for whoever may open Alliances. Opens the partner's page.

import { listDirectory } from '../../../link/partners.js';
import { alliancePartnerLink } from '../../../allianceLinks.js';
import { hitOf } from '../text.js';
import type { SearchAdapter } from '../registry.js';
import type { SearchHit, SearchRecord } from '../../../search/kinds.js';
import type { LinkEntry } from '../../../link/types.js';

const recordOf = (p: LinkEntry): SearchRecord => ({
    kind: 'partner', id: p.id, title: p.name, sub: 'Partner', link: alliancePartnerLink(p.id), status: 'Paired', ...(p.tag ? { mono: p.tag } : {}),
});

export const partnerAdapter: SearchAdapter = {
    kind: 'partner',
    mirrors: { subset: 'link_partners' },
    dated: false,
    involves: false,
    statements: 1,
    matches: ['alliance_peers.label', 'alliance_peers.peer_org_name', 'alliance_peers.peer_org_tag'],
    async read({ words, since, before, involves }) {
        if (since !== null || before !== null || involves !== null) throw new Error('partner: no date or member narrows a partner');
        const rows: SearchHit[] = [];
        for (const p of await listDirectory()) {
            const tags = p.tag ? [p.tag] : [];
            const hit = hitOf(words, { exact: tags, names: [p.name, ...(p.theirName ? [p.theirName] : []), ...tags], body: [] }, { ...recordOf(p), at: null, mine: false });
            if (hit) rows.push(hit);
        }
        return { rows, more: false, state: 'server' };
    },
    recheck: {
        statements: 1,
        async read({ ids }) {
            return (await listDirectory()).filter((p) => ids.includes(p.id)).map(recordOf);
        },
    },
};
