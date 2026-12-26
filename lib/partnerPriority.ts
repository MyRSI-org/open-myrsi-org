// =============================================================================
// Partner priority as the queues draw it. Import-free of server code: the browser program reads it.
// =============================================================================
// The server marks a request `partnerPriority` (lib/db.ts decoratePartnerPriority) only for a request:dispatch viewer, only
// while our grant to the partner it was stamped for is in force. The queue chips it and draws it first while it is open;
// a closed one keeps the chip and its place in time.

import { isActiveStatus } from './requestStates.js';
import type { ServiceRequestStatus } from '../types.js';

/** The chip's words. */
export const PARTNER_PRIORITY_CHIP = 'Partner · priority';

interface PriorityRow { readonly status: ServiceRequestStatus; readonly partnerPriority?: true }

const first = (r: PriorityRow): number => (r.partnerPriority === true && isActiveStatus(r.status) ? 1 : 0);

/** `order` with every open partner-priority row ahead of the rest (each part still in `order`). */
export function priorityFirst<R extends PriorityRow>(order: (a: R, b: R) => number): (a: R, b: R) => number {
    return (a, b) => first(b) - first(a) || order(a, b);
}
