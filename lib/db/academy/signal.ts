// The staff realtime signal (`academy_update`, a STAFF event joined on academy:instruct). Id-only, with the kind of
// record that changed beside its id so an open course, run or enrolment re-reads. It is not a notice: a member hears of
// their own Academy work through the inbox (`notification_update`). The catalogue's signal (`academy_catalogue_update`, a
// BASE event): a published course came, went or changed its face, so a member who holds academy:view alone (off the staff
// stream) reads their Learning, Catalogue and course page again. It names nothing (`{}`): every stream on the base topic
// hears it, a Client's too, and a Client reads no Academy.

import { broadcastToOrg } from '../common.js';

export type AcademyUpdate =
    | { kind: 'course'; courseId: string }
    | { kind: 'run'; sessionId: string }
    | { kind: 'enrolment'; enrollmentId: string; sessionId: string };

/** One id-only `academy_update` on the org's staff channel. Never throws (the broadcast is best-effort). */
export function signalAcademy(organizationId: string, payload: AcademyUpdate): void {
    void broadcastToOrg(organizationId, 'academy_update', payload);
}

/**
 * One `academy_catalogue_update` on the org's base channel, naming nothing: the catalogue changed (a course published, archived,
 * restored to published, or a published course's details edited). Never throws (best-effort, as above).
 */
export function signalAcademyCatalogue(organizationId: string): void {
    void broadcastToOrg(organizationId, 'academy_catalogue_update', {});
}
