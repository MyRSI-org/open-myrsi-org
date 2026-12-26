// v16 Events EA: the four event acts. `event:` is a PROTECTED_PREFIXES namespace (api/services.ts), refused to the system
// Client ROLE ID (CLIENT_DENIED_NAMESPACES) and to an org whose Operations is off (OPTIONAL_FEATURE_NAMESPACES, feature
// `operations`). The map: post on operations:create; change, cancel and answer on operations:view, the
// author-or-operations:manage check and the read rule in lib/db/events.ts. Patch day's acts are builder 2's and live under
// `logistics:` and `platform:`, not here.
import * as db from '../../lib/db.js';

interface EventPayload {
    organizationId: string;
    /** Dispatcher-forced: the authenticated member with their resolved permissions (payload.user). */
    user: { id: number; permissions?: string[] };
    eventId?: unknown;
    title?: unknown;
    startsAt?: unknown;
    placeLabel?: unknown;
    audience?: unknown;
    unitId?: unknown;
    onPublicPage?: unknown;
    answer?: unknown;
}

export const postEventAction = (p: EventPayload) =>
    db.postEvent(p.organizationId, p.user, { title: p.title, startsAt: p.startsAt, placeLabel: p.placeLabel, audience: p.audience, unitId: p.unitId, onPublicPage: p.onPublicPage });

export const updateEventAction = (p: EventPayload) =>
    db.updateEvent(p.organizationId, p.user, { eventId: p.eventId, title: p.title, startsAt: p.startsAt, placeLabel: p.placeLabel, onPublicPage: p.onPublicPage });

export const cancelEventAction = (p: EventPayload) => db.cancelEvent(p.organizationId, p.user, { eventId: p.eventId });

export const answerEventAction = (p: EventPayload) => db.answerEvent(p.organizationId, p.user, { eventId: p.eventId, answer: p.answer });

export const eventActions = {
    'event:post': postEventAction,
    'event:update': updateEventAction,
    'event:cancel': cancelEventAction,
    'event:answer': answerEventAction,
};
