// Alliances on a server of your own: a partner is another server, paired by a code each side reads out to the other. The permissions
// are in api/services.ts: what opens, changes or ends a line to another server is `alliance:sign`.
import { connectPartner, forgetPartner, newCode, saveOurCard } from '../../lib/link/partners.js';
import { acceptOperation, answerOperation, declineOperation, withdrawAnswer, type LinkViewer } from '../../lib/link/guest.js';
import { changePartner, pairWith, partWith } from '../../lib/link/index.js';
import { syncNow } from '../../lib/link/engine.js';

interface Payload {
    userId: number;
    user?: LinkViewer | null;
    partnerId?: unknown;
    operationId?: unknown;
    label?: unknown; type?: unknown; inboundMaxClearance?: unknown; outboundMaxClearance?: unknown; channels?: unknown;
    baseUrl?: unknown; code?: unknown; again?: unknown;
    card?: unknown;
    answer?: unknown; ship?: unknown; ready?: unknown;
}
const DONE = { success: true } as const;
/** The member the dispatcher signed in, never one the payload describes. */
const viewerOf = (p: Payload): LinkViewer => ({ ...(p.user ?? {}), id: p.userId });

export const allianceActions = {
    'alliance:new_code': () => newCode(),
    'alliance:add_partner': (p: Payload) => pairWith({ label: p.label, baseUrl: p.baseUrl, peerCode: p.code, type: p.type, partnerId: p.partnerId, again: p.again }),
    'alliance:connect_partner': (p: Payload) => connectPartner(p.partnerId),
    'alliance:change_partner': async (p: Payload) => {
        await changePartner(p.partnerId, { label: p.label, type: p.type, inboundMaxClearance: p.inboundMaxClearance, outboundMaxClearance: p.outboundMaxClearance, channels: p.channels });
        return DONE;
    },
    'alliance:end_partner': async (p: Payload) => { await partWith(p.partnerId, p.userId); return DONE; },
    'alliance:forget_partner': async (p: Payload) => { await forgetPartner(p.partnerId); return DONE; },
    'alliance:save_card': async (p: Payload) => { await saveOurCard(p.card); return DONE; },
    'alliance:sync_partner': async (p: Payload) => { await syncNow(p.partnerId); return DONE; },
    'alliance:accept_operation': async (p: Payload) => { await acceptOperation(p.operationId, viewerOf(p), p.partnerId); return DONE; },
    'alliance:decline_operation': async (p: Payload) => { await declineOperation(p.operationId, viewerOf(p)); return DONE; },
    'alliance:answer_operation': (p: Payload) => answerOperation(p.operationId, viewerOf(p), { answer: p.answer, ship: p.ship, ready: p.ready }),
    'alliance:withdraw_answer': (p: Payload) => withdrawAnswer(p.operationId, viewerOf(p)),
};
