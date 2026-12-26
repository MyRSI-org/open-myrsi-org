// POST /api/livekit/webhook/:orgId, an org's own LiveKit telling us who joined. Server only.
//
// LiveKit has no revocation: a client that keeps the token LiveKit refreshed for it can walk back in after a removal. An org that
// points its LiveKit's webhook here has every join judged at once (lib/commsCut.ts judgeJoin): a member who has lost the net, or a
// join timed at or before their sessions ended, is taken out within a second. Optional: without it the minute pass judges the room.
//
// In order: the org's LiveKit settings from memory (lib/livekitDoor.ts: the minute pass's listing, no read per delivery; settings
// that cannot be read 503); the signature, LiveKit's JWT over the body's hash, with the org's own API key and secret. A door that is
// not an org id, an org with no LiveKit and a delivery not signed by the org's LiveKit are all 401 alike: an org with no LiveKit is
// checked against a key nobody holds, so neither the answer nor its time says which orgs use voice. Then only `participant_joined`
// is acted on: within the org's ceiling (JOINS_PER_MINUTE, past it 429 and nobody judged; LiveKit retries and the minute pass judges
// the room), answered 200 at once and judged after the answer (the judgment never throws). Nothing logged holds the body, the
// header, an identity or a room name.
import type { Request, Response } from 'express';
import { WebhookReceiver } from 'livekit-server-sdk';
import { judgeJoin, orgsWithLiveKit } from '../lib/commsCut.js';
import { joinWithinCeiling, liveKitDoorConfig } from '../lib/livekitDoor.js';
import { log as baseLog } from '../lib/log.js';

const log = baseLog.child({ module: 'api.livekitWebhook' });

const ORG_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The key and secret an org with no LiveKit is checked against, so its 401 costs the check a configured org's refusal does. */
const NO_LIVEKIT_KEY = 'no-livekit-at-this-door';
const NO_LIVEKIT_SECRET = 'no-livekit-at-this-door-nobody-holds-this-secret';
const refused = (res: Response): void => { res.status(401).json({ message: 'Unauthorized' }); };

/** The join time LiveKit gives (ms, else seconds), or null. */
function joinedAtMsOf(participant: { joinedAtMs?: unknown; joinedAt?: unknown } | undefined): number | null {
    const ms = Number(participant?.joinedAtMs ?? 0);
    if (Number.isFinite(ms) && ms > 0) return ms;
    const s = Number(participant?.joinedAt ?? 0);
    return Number.isFinite(s) && s > 0 ? s * 1000 : null;
}

export default async function livekitWebhook(req: Request, res: Response): Promise<void> {
    const orgId = String(req.params.orgId ?? '');
    if (!ORG_ID.test(orgId)) {
        refused(res);
        return;
    }
    const organizationId = orgId.toLowerCase();
    const config = await liveKitDoorConfig(organizationId, orgsWithLiveKit).catch(() => null);
    if (config === null || config.state === 'unreadable') {
        res.status(503).json({ message: 'Try again later' });
        return;
    }
    const configured = config.state === 'configured';
    const body = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
    const authorization = req.get('authorization') ?? '';
    let event: Awaited<ReturnType<WebhookReceiver['receive']>>;
    try {
        if (body === '' || authorization === '') throw new Error('unsigned');
        const receiver = configured
            ? new WebhookReceiver(config.apiKey, config.apiSecret)
            : new WebhookReceiver(NO_LIVEKIT_KEY, NO_LIVEKIT_SECRET);
        event = await receiver.receive(body, authorization);
        if (!configured) throw new Error('no LiveKit');
    } catch {
        if (configured) log.info('a LiveKit webhook was refused: not signed by the org\'s LiveKit', { organizationId });
        refused(res);
        return;
    }
    if (event.event !== 'participant_joined') {
        res.status(200).json({ ok: true });
        return;
    }
    const within = joinWithinCeiling(organizationId);
    if (!within.ok) {
        res.setHeader('Retry-After', String(within.retryAfter));
        res.status(429).json({ message: 'Too many requests' });
        return;
    }
    res.status(200).json({ ok: true });
    // The settings this delivery was checked with are the ones the join is judged with, so the judgment reads none.
    const result = await judgeJoin(organizationId, event.room?.name, event.participant?.identity, joinedAtMsOf(event.participant), config);
    if (result.removed > 0) log.info('a join was judged and taken out', { organizationId, removed: result.removed });
}
