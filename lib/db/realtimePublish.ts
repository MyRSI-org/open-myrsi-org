// The only transport for an org signal: the live relay's hub (lib/live/hub.ts), which writes it to that org's open streams
// on that channel (GET /api/live). Nothing leaves for Supabase: the server posts to no Realtime endpoint and opens no
// channel, so no Realtime message quota is spent.
//
// The topic must be well formed (isWellFormedOrgTopic: an org prefix and a lowercase uuid, the hub's keys); anything else is
// refused here and logged, never handed on. The check lives here only, so a test that replaces this module still captures
// a fixture topic such as 'db-changes-org-a'. Payloads are the caller's, id-only as broadcastToOrg shapes them. The hub's
// fan-out never throws into the mutation path, and neither does this.
//
// A request's own news is addressed by the request's rows: broadcastToOrg hands over how to read them (`requestFacts`, built
// from the shaped id and the org alone), and they are read only when some open stream of the org needs them
// (liveHub.wantsRequestFacts): an org with no stream off the request board, or none at all, costs no read. A read that fails or
// throws is "could not tell" (the hub's id-less fallback).

import { log as baseLog } from '../log.js';
import { isWellFormedOrgTopic } from '../realtimeChannels.js';
import { liveHub, parseOrgTopic } from '../live/hub.js';
import { REQUEST_ADDRESSED_EVENTS } from '../liveWire.js';
import type { RequestReadFacts } from './requestScope.js';

const log = baseLog.child({ module: 'db.realtimePublish' });

/** How a signal is addressed past its topic: a request's rows, read only when a stream needs them. */
export interface OrgSignalAddressing {
    requestFacts?: () => Promise<RequestReadFacts | null>;
}

/** Whether this signal's request rows are to be read: a request signal with a reader, and an org stream that needs them. */
function wantsRequestFacts(topic: string, event: string, addressing: OrgSignalAddressing | undefined): addressing is Required<OrgSignalAddressing> {
    if (!addressing?.requestFacts || !REQUEST_ADDRESSED_EVENTS.has(event)) return false;
    const orgId = parseOrgTopic(topic)?.orgId;
    return !!orgId && liveHub.wantsRequestFacts(orgId);
}

/** Publish one org signal to the live hub. Never throws. */
export async function publishOrgSignal(topic: string, event: string, payload: Record<string, unknown> = {}, addressing?: OrgSignalAddressing): Promise<void> {
    if (!isWellFormedOrgTopic(topic)) {
        log.error('org signal refused: the topic is not an org channel', {
            event, topic: String(topic).slice(0, 80),
        });
        return;
    }
    try {
        // No read wanted: handed on at once, as every other signal is.
        if (!wantsRequestFacts(topic, event, addressing)) {
            liveHub.publish(topic, event, payload);
            return;
        }
        let requestFacts: RequestReadFacts | null = null;
        try {
            requestFacts = await addressing.requestFacts();
        } catch (e) {
            log.warn('a request signal could not be addressed; sent naming no request off the board', { event, reason: e instanceof Error ? e.name : 'unknown' });
        }
        liveHub.publish(topic, event, payload, requestFacts);
    } catch (e) {
        log.warn('org signal not handed to the live hub', { event, topic, reason: e instanceof Error ? e.name : 'unknown' });
    }
}
