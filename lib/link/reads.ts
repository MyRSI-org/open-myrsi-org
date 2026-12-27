// What the screens read of partners. api/query.ts has judged the permission, the module switch and the Client role before this.
import { permissionSatisfied } from '../permissionImplications.js';
import type { AlliancePartnersAnswer, PartnersFor } from '../alliancePartners.js';
import { moduleSwitchOf } from '../db/common.js';
import { ORG, handleSupabaseError, refuse, supabase } from './store.js';
import { LISTED_MAX, channelsOf, isPartnerId, listDirectory, listPartners, ourCard, theirs } from './partners.js';
import { nameFrom, nameOf } from './names.js';
import { ourCeiling } from './share.js';
import { listOperations, readOperation, type LinkViewer } from './guest.js';
import type { LinkPartnersAnswer, LinkShares } from './types.js';
import { allyChannels } from '../myrsiAlly/channels.js';
import { CROSSED, allyDesk, allyOfs } from '../myrsiAlly/desk.js';
import { readTalk } from '../myrsiAlly/messages.js';
import { isMyrsi, liveAllies } from '../myrsiAlly/store.js';

export type LinkSubset = 'link_partners' | 'link_partner_shares' | 'link_partner_talk' | 'link_operations' | 'link_operation';
const holds = (v: LinkViewer, p: string): boolean => permissionSatisfied(v.permissions as string[] | undefined, p);

/** Addresses, ceilings and the state of the line are for those who look after partners. Everybody else reads who they are. */
async function partners(viewer: LinkViewer): Promise<LinkPartnersAnswer> {
    if (!holds(viewer, 'alliance:manage') && !holds(viewer, 'alliance:sign')) return { managed: false, partners: await listDirectory() };
    const [card, ceiling] = await Promise.all([ourCard(), ourCeiling()]);
    const [list, desk, allies] = await Promise.all([listPartners(card), allyDesk(), allyOfs()]);
    const all = list.map((p) => ({ ...p, baseUrl: isMyrsi({ base_url: p.baseUrl }) ? '' : p.baseUrl, ally: allies.get(p.id) ?? null }));
    // Theirs met ours and stands in its place. One that ended long ago has no line of its own left to draw
    return { managed: true, partners: all.filter((p) => p.ally ? p.ally.ended !== CROSSED : p.baseUrl !== ''), card, ceiling, desk };
}

/** Their operations are read behind our Operations (api/query.ts) and Alliances (here). */
async function withAlliancesOn(): Promise<void> {
    if (await moduleSwitchOf(ORG, 'alliances') !== true) throw refuse('This module is not enabled for this organization.', 'authz.module.denied', {}, 403);
}

export async function readLink(subset: LinkSubset, viewer: LinkViewer, param: (name: string) => string | undefined): Promise<Record<string, unknown>> {
    switch (subset) {
        case 'link_partners': return { linkPartners: await partners(viewer) };
        case 'link_partner_shares': {
            const id = param('id');
            if (!isPartnerId(id)) throw refuse('Invalid id parameter', 'link.refused', {}, 400);
            const [roster, fleet] = await Promise.all([theirs(id, 'roster'), theirs(id, 'fleet')]);
            const unread = [...(roster === undefined ? ['roster' as const] : []), ...(fleet === undefined ? ['fleet' as const] : [])];
            return { linkShares: { roster: roster ?? null, fleet: fleet ?? null, unread } satisfies LinkShares };
        }
        case 'link_partner_talk': {
            const id = param('id');
            if (!isPartnerId(id)) throw refuse('Invalid id parameter', 'link.refused', {}, 400);
            return { linkTalk: await readTalk(id, viewer) };
        }
        case 'link_operations': await withAlliancesOn(); return { linkOperations: await listOperations(viewer) };
        case 'link_operation': await withAlliancesOn(); return { linkOperation: await readOperation(param('id'), viewer) };
    }
}

/** The partners an operation may ask, or a bulletin reaches, in the shape those two screens already read. */
export async function partnersFor(forWhat: PartnersFor): Promise<AlliancePartnersAnswer> {
    const { data, error } = await supabase.from('alliance_peers').select('id, base_url, label, peer_org_name, peer_org_tag, channels, outbound_max_clearance')
        .eq('organization_id', ORG).eq('status', 'Active').order('label', { ascending: true }).limit(LISTED_MAX);
    handleSupabaseError({ error, message: 'The partners could not be read' });
    const channel = forWhat === 'bulletins' ? 'bulletins' : 'operations';
    const ceiling = forWhat === 'bulletins' ? await ourCeiling() : 0;
    // An org on myrsi.org takes them while nothing is held, and operations only while it shares its own
    const open = (data ?? []).some(isMyrsi) ? new Set((await liveAllies()).filter((a) => a.held_why === null && allyChannels(a.channels)[channel] && (channel === 'bulletins' || a.their_share?.operations === true)).map((a) => a.id)) : new Set<string>();
    return {
        for: forWhat,
        partners: (data ?? []).filter((p) => (isMyrsi(p) ? open.has(String(p.id)) : channelsOf(p.channels)[channel] === true)).map((p) => ({
            orgId: String(p.id), name: nameOf(p), code: nameFrom(p.peer_org_tag, 32),
            ...(forWhat === 'bulletins' ? { ceiling: Math.min(ceiling, Number(p.outbound_max_clearance) || 0) } : {}),
        })),
    };
}
