// Nothing a member reports leaves this server: no action sends it on, and every report on a listing is the org's own to decide.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { fullPermissionMap } from '../api/services';
import { supportActions } from '../api/actions/support';
import { marketplaceActions } from '../api/actions/marketplace';
import { createMarketplaceListing } from '../lib/db/marketplace';
import { assertFeaturesPatch } from '../lib/db/organizations';
import { REPORT_DEFAULT_QUEUE, reportQueueFor } from '../lib/marketplace';
import { MODULE_SWITCHES } from '../lib/modules';

it('the actions that passed a report on are gone from the server', () => {
    for (const a of ['support:triage_escalate', 'support:triage_endorse', 'support:go_direct', 'support:answer_question', 'support:set_credit', 'support:voice', 'support:unvoice', 'support:mark_answer', 'marketplace:escalate_report']) {
        expect(fullPermissionMap, a).not.toHaveProperty([a]);
        expect({ ...supportActions, ...marketplaceActions }, a).not.toHaveProperty([a]);
    }
    for (const a of ['support:file_report', 'support:file_ask', 'support:triage_answer', 'support:triage_decline']) expect(supportActions, a).toHaveProperty([a]);
});
it('a report on a listing waits at the desk here, whoever sent it', () => {
    expect(REPORT_DEFAULT_QUEUE).toBe('org');
    for (const r of [{ reporterOrgId: 'a', listingOrgId: 'a' }, { reporterOrgId: null, listingOrgId: null }, { reporterOrgId: 'a', listingOrgId: 'a', contractOrgIds: ['a', 'b'] }]) expect(reportQueueFor(r)).toBe('org');
});
it('trading beyond the org can not be turned on, and no page offers it', () => {
    expect(() => assertFeaturesPatch({ marketplace: { cross_org_visible: true } }, 'an-org')).toThrow();
    expect(() => assertFeaturesPatch({ marketplace: { barter_enabled: true } }, 'an-org')).not.toThrow();
    expect(JSON.stringify(MODULE_SWITCHES)).not.toContain('cross_org_visible');
});
it('a listing for anybody beyond the org is refused before anything is written', async () => {
    const listing = { kind: 'item', listingType: 'sell', categoryId: 1, title: 'A boat', quantity: 1, priceUec: 1, priceType: 'fixed' };
    for (const visibility of ['platform', 'allied']) {
        await expect(createMarketplaceListing({ ...listing, visibility } as never, 1, 'an-org')).rejects.toThrow('Listings here are for this org.');
    }
});
it('the help says whose listings are on the Marketplace: the org and its members', () => {
    const help = readFileSync('components/help/HowItWorks.tsx', 'utf8');
    expect(help).toContain('for sale and wanted by your org and its members.');
    expect(help).not.toMatch(/trades? beyond (itself|the org|your org)|allies who trade with you/i);
});
