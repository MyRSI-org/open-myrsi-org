// The week's `milestone`: a contract milestone's act on the day it happened. A milestone has no due date anywhere (schema,
// canvas, the pass's own "NO DATES YET"), so the week places what was done. Gated as the contract list is (action
// `marketplace:contracts`: marketplace:contract, never a Client). Mine: contracts on the viewer's own member side; The org:
// the org's side, only for a member who may act for it (lib/db/marketplace/reads/contracts.ts readWeekMilestones, one
// statement); for anyone else the kind is ABSENT in The org, as the list refuses them that scope, never a group with no rows.
// A row: "Stage 2 of 3 delivered: Medigel run", received, "Marked done", unwound; the contract's reference beneath. Never the
// milestone's description, an amount, the money state, the thread or the counterparty's members.

import { readWeekMilestones, type WeekMilestoneAct } from '../../marketplace/reads/contracts.js';
import { contractRef } from '../../../marketplace.js';
import type { WeekAdapter } from '../registry.js';
import type { WeekRow, WeekScope } from '../../../week/kinds.js';

export const MILESTONE_WEEK_WORDS = Object.freeze({
    delivered: 'delivered',
    received: 'received',
    done: 'marked done',
    unwound: 'unwound',
});

/** The contract's record on the Marketplace. */
export const contractWeekLink = (contractId: string): string => `?view=marketplace&contract=${contractId}`;

/** The act's words: a stage's place and its act ("Stage 2 of 3 delivered"), a plain milestone's act alone ("Marked done"). */
export function milestoneActWords(a: Pick<WeekMilestoneAct, 'act' | 'stage'>): string {
    const act = MILESTONE_WEEK_WORDS[a.act];
    return a.stage ? `Stage ${a.stage.n} of ${a.stage.of} ${act}` : `${act.charAt(0).toUpperCase()}${act.slice(1)}`;
}

/** A week row of one act, field by field. */
export function milestoneWeekRow(a: WeekMilestoneAct, scope: WeekScope): WeekRow {
    const words = milestoneActWords(a);
    return {
        kind: 'milestone',
        id: `${a.milestoneId}:${a.act}`,
        title: a.contractTitle.trim() === '' ? words : `${words}: ${a.contractTitle.trim()}`,
        sub: contractRef(a.contractId),
        at: a.at,
        endsAt: null,
        link: contractWeekLink(a.contractId),
        mine: scope === 'mine',
    };
}

const MINE: readonly WeekScope[] = ['mine'];
const ORG: readonly WeekScope[] = ['org'];

export const milestoneWeekAdapter: WeekAdapter = {
    kind: 'milestone',
    parts: [
        { key: 'mine', mirrors: { action: 'marketplace:contracts' }, scopes: MINE },
        { key: 'org', mirrors: { action: 'marketplace:contracts' }, scopes: ORG },
    ],
    scopes: ['mine', 'org'],
    statements: 1,
    async read({ organizationId, viewer, scope, window, parts, cap }) {
        if (!parts.includes(scope === 'org' ? 'org' : 'mine')) return { rows: [], more: false, partial: false };
        const got = await readWeekMilestones(organizationId, viewer.id, scope === 'org' ? 'org' : 'mine', { from: window.from, to: window.to, cap });
        // The org's side to a member who may not act for it: the list refuses the scope, so the kind is absent, not empty.
        if (got.notForOrg === true) return { rows: [], more: false, partial: false, absent: true };
        return { rows: got.acts.map((a) => milestoneWeekRow(a, scope)), more: got.more, partial: false };
    },
};
