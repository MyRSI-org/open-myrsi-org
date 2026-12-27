// Who hears what of an alliance on myrsi.org: the notices of Alliances, in their fixed words, to those who sign for the org or look after
// its partners. What is owed is closed by whatever settles it. A notice that fails takes nothing back.
import { ALLIANCE_CLOSED, ALLIANCE_NOTICE_WORDS, allianceManageHolders, allianceSignHolders, byActor, resolveAllianceOwed, sendAllianceNotice, type AllianceNoticeType } from '../db/alliances/notices.js';
import { ORG } from './store.js';

const send = async (type: AllianceNoticeType, words: { title: string; body: string }, partnerId: string, to: readonly number[]): Promise<void> => {
    await sendAllianceNotice(ORG, to, { type, title: words.title, body: words.body, sourceId: partnerId, metadata: { allianceId: partnerId }, vetted: true });
};
export const tellAsked = async (id: string): Promise<void> => send('alliance_request', ALLIANCE_NOTICE_WORDS.alliance_request, id, await allianceSignHolders(ORG));
export const tellAnswered = async (id: string, yes: boolean): Promise<void> =>
    send('alliance_request_answered', ALLIANCE_NOTICE_WORDS.alliance_request_answered[yes ? 'accepted' : 'declined'], id, await allianceSignHolders(ORG));
export const tellTheyEnded = async (id: string): Promise<void> => send('alliance_standing_changed', ALLIANCE_NOTICE_WORDS.alliance_standing_changed, id, await allianceSignHolders(ORG));
export const tellMessage = async (id: string): Promise<void> => send('alliance_message', ALLIANCE_NOTICE_WORDS.alliance_message, id, await allianceManageHolders(ORG));

/** Nothing about this partner waits for anybody any more. */
export const settleOwed = (id: string, byUserId: number | null = null): Promise<number> => resolveAllianceOwed(ORG, id, ['alliance_request', 'alliance_message'], byActor(byUserId));
export const settleMessages = (id: string, byUserId: number): Promise<number> => resolveAllianceOwed(ORG, id, ['alliance_message'], byActor(byUserId));
export async function tellEnded(ids: readonly string[]): Promise<void> {
    for (const id of ids) await resolveAllianceOwed(ORG, id, ['alliance_request', 'alliance_message'], ALLIANCE_CLOSED);
}
