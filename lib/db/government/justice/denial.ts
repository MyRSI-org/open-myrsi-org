// Justice's refusals: every one a RenderableDenial in the words lib/justice.ts holds, so the dispatcher answers its
// status with the words and a code (one audit record, ids only) and never a 500. A refusal on authority audits as a
// permission denial, one on a record of another org as a cross-org denial, every other as a refusal of state.

import { RenderableDenial } from '../../../errors.js';
import { JUSTICE_RAISES, JUSTICE_UNREAD_WORDS, JUSTICE_WORDS, type JusticeRefusal } from '../../../justice.js';

export function justiceDenial(
    code: JusticeRefusal,
    fields: Record<string, unknown>,
    opts: { words?: string; auditEvent?: string } = {},
): RenderableDenial {
    const { status, words } = JUSTICE_WORDS[code];
    const auditEvent = opts.auditEvent ?? (status === 403 ? 'authz.permission_denied' : 'government.justice.refused');
    return new RenderableDenial(opts.words ?? words, {
        auditEvent,
        outcome: auditEvent.startsWith('authz.') ? 'denied' : 'refused',
        clientCode: code,
        httpStatus: status,
        fields,
    });
}

/** A read the court decides on failed: a 503 in words, never a guess. */
export function justiceUnread(which: keyof typeof JUSTICE_UNREAD_WORDS, fields: Record<string, unknown>): RenderableDenial {
    return new RenderableDenial(JUSTICE_UNREAD_WORDS[which], {
        auditEvent: 'government.justice.unread',
        outcome: 'refused',
        clientCode: 'JUSTICE_UNREAD',
        httpStatus: 503,
        fields,
    });
}

/** A P0001 word 029's functions raise, as its refusal; null for any other error (the caller throws it as a failure). */
export function denialOfRaise(error: { code?: string; message?: string } | null | undefined, fields: Record<string, unknown>): RenderableDenial | null {
    if (!error) return null;
    // The one-hearing index answers a race the advisory lock did not see as the same refusal.
    if (error.code === '23505' && /government_cases_one_open/.test(error.message ?? '')) return justiceDenial('CASE_OPEN', fields);
    if (error.code !== 'P0001') return null;
    const code = JUSTICE_RAISES[error.message ?? ''];
    return code ? justiceDenial(code, fields) : null;
}
