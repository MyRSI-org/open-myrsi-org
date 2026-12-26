// How long Government's texts may be, held on the server. A comment and a candidate's statement need only a member, and each is
// read back whole beside many others, so a text with no bound was a page nobody could open. The bounds are what each text's own
// form already holds (BillEditor, MotionEditor, OrderEditor, ElectionRecordPage, CallElectionModal, the console's Government
// forms); past one a save is refused in words, never cut.
//
// A rich document (a bill, a motion's explanation, the constitution) is held by its size, as a Wiki draft is: its blocks and its
// pictures are bounded where it is cleaned (lib/tiptapValidate.ts), its words were not.

import { refusedDenial } from '../../errors.js';
import { WIKI_DRAFT_BYTES_MAX } from '../../wiki/vocab.js';

export const GOV_TEXT_MAX = Object.freeze({
    comment: 2000,
    statement: 500,
    title: 200,
    billSummary: 600,
    orderNumber: 40,
    orderTitle: 180,
    orderPreamble: 600,
    orderBody: 10_000,
    orderRationale: 2000,
    structureName: 100,
    description: 2000,
    /** An icon's name, a branch's type, how an office is filled, how an election is counted. */
    kind: 80,
});
export type GovTextField = keyof typeof GOV_TEXT_MAX;

/** The bytes of a rich document as stored. */
export const GOV_DOC_BYTES_MAX = WIKI_DRAFT_BYTES_MAX;

const refused = (organizationId: string, words: string) => refusedDenial(words, {
    auditEvent: 'government.text.refused', httpStatus: 400, clientCode: 'GOV_TEXT', fields: { organizationId },
});

/**
 * `value` is text of at most its field's length, or a 400 in words. Absent (undefined, null) passes: whether a text is needed is
 * its writer's to say. Characters are counted as a reader does (code points, the ends' spaces left out); the stored length, spaces
 * and all, is still at most twice that. A NUL is refused: Postgres stores none.
 */
export function assertGovText(organizationId: string, field: GovTextField, label: string, value: unknown): void {
    if (value === undefined || value === null) return;
    if (typeof value !== 'string') throw refused(organizationId, `${label} must be text.`);
    const max = GOV_TEXT_MAX[field];
    if (value.length > max * 2 || [...value.trim()].length > max) {
        throw refused(organizationId, `${label} can be at most ${max.toLocaleString('en-GB')} characters.`);
    }
    if (value.includes('\0')) throw refused(organizationId, `${label} holds a character that can't be saved.`);
}

/** A rich document, cleaned and as it would be stored, is at most GOV_DOC_BYTES_MAX, or a 400 in words. */
export function assertGovDocSize(organizationId: string, label: string, doc: unknown): void {
    if (doc === undefined || doc === null) return;
    if (Buffer.byteLength(JSON.stringify(doc) ?? '', 'utf8') > GOV_DOC_BYTES_MAX) {
        throw refused(organizationId, `${label} is too large to save. Shorten it and try again.`);
    }
}
