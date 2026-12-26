// A withheld row's opaque handle. Server only.
//
// A withheld row (kept and counted in place, its place and age only) never carries its case's uuid, its interview's id, its
// appeal's id or a reference derived from them, because the same uuid is on the ledger beside the case's subject. It carries
// a handle instead: AES-256-GCM (lib/crypto.ts's idiom: a random IV and the auth tag) under a key DERIVED for this one
// purpose (never the raw key, never a new variable). The org, the viewer, the row's kind and its expiry are bound in (the
// first three as associated data, the expiry inside the sealed text), so a handle opens only for the org and the viewer it
// was made for, for its own kind, inside its day. A random IV makes every handle new: the same case read twice, or by two
// viewers, gives handles that share nothing.
//
// The handle only stands in for the id: whoever opens it hands the id to caseAccess, which decides exactly as before.
// open() answers null for anything it cannot open (forged, expired, another org's, another viewer's, another kind's, or
// no key): the caller's ONE 404 in words, never a crypto error's text. Without the key, seal() throws (fail closed: a
// withheld row is never sent with its id instead).

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { CASE_HANDLE_RE, PEOPLE_CASE_GONE, isCaseHandle, isPeopleUuid } from './peopleOpsReads.js';
import { RenderableDenial } from './errors.js';

/** What a handle stands for: a row's id, or a list cursor that would otherwise name a row the viewer was not shown. */
export type CaseHandleKind =
    | 'case' | 'interview' | 'appeal'
    | 'casework-cursor' | 'interviews-cursor' | 'appeals-cursor' | 'member-casework-cursor' | 'recruitment-cursor';

/** Who the handle is for: the org and the viewer (the dispatcher's resolved member, never a request value). */
export interface CaseHandleViewer { organizationId: string; userId: number }

/**
 * A day. A page the viewer keeps open re-reads its rows (on mount and on every relay), so a live page always holds fresh
 * handles; a handle copied out of one opens for its own viewer only, and for a working day at most.
 */
export const CASE_HANDLE_TTL_MS = 24 * 60 * 60 * 1000;

const PREFIX = 'h1_';
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const HKDF_SALT = 'myrsi-case-handle';
const HKDF_INFO = 'myrsi/withheld-row-handle/v1 aes-256-gcm';

let rawSeen: string | undefined;
let derived: Buffer | null = null;
function handleKey(): Buffer | null {
    const raw = process.env.SECRETS_ENCRYPTION_KEY;
    if (raw !== rawSeen) {
        rawSeen = raw;
        derived = raw ? Buffer.from(hkdfSync('sha256', Buffer.from(raw, 'utf8'), HKDF_SALT, HKDF_INFO, 32)) : null;
    }
    return derived;
}

const isViewer = (v: CaseHandleViewer): boolean =>
    !!v && typeof v.organizationId === 'string' && v.organizationId !== '' && Number.isSafeInteger(v.userId) && v.userId > 0;

/** The associated data: the handle is bound to these, and to nothing it carries. */
const boundTo = (v: CaseHandleViewer, kind: CaseHandleKind): Buffer =>
    Buffer.from(`case-handle/v1\u0000${v.organizationId}\u0000${v.userId}\u0000${kind}`, 'utf8');

/** Seal `value` (an id, or a cursor) for this viewer and kind. Throws on a missing key or viewer (fail closed). */
export function sealCaseHandle(viewer: CaseHandleViewer, kind: CaseHandleKind, value: string, nowMs: number = Date.now()): string {
    const key = handleKey();
    if (!key) throw new Error('SECRETS_ENCRYPTION_KEY is not configured. Refusing to send a withheld row.');
    if (!isViewer(viewer)) throw new Error('sealCaseHandle: the viewer is required');
    if (typeof value !== 'string' || value === '') throw new Error('sealCaseHandle: a value is required');
    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_LENGTH });
    cipher.setAAD(boundTo(viewer, kind));
    const sealed = Buffer.concat([cipher.update(`${nowMs + CASE_HANDLE_TTL_MS}|${value}`, 'utf8'), cipher.final()]);
    return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString('base64url');
}

/** The value a handle stands for, or null: forged, expired, another org's, viewer's or kind's, or no key. Never throws. */
export function openCaseHandle(viewer: CaseHandleViewer, kind: CaseHandleKind, handle: unknown, nowMs: number = Date.now()): string | null {
    const key = handleKey();
    if (!key || !isViewer(viewer) || typeof handle !== 'string' || !CASE_HANDLE_RE.test(handle)) return null;
    const bytes = Buffer.from(handle.slice(PREFIX.length), 'base64url');
    if (bytes.length <= IV_LENGTH + TAG_LENGTH) return null;
    let text: string;
    try {
        const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, IV_LENGTH), { authTagLength: TAG_LENGTH });
        decipher.setAAD(boundTo(viewer, kind));
        decipher.setAuthTag(bytes.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH));
        text = Buffer.concat([decipher.update(bytes.subarray(IV_LENGTH + TAG_LENGTH)), decipher.final()]).toString('utf8');
    } catch {
        return null;
    }
    const bar = text.indexOf('|');
    const expires = bar > 0 ? Number(text.slice(0, bar)) : NaN;
    if (!Number.isSafeInteger(expires) || expires <= nowMs) return null;
    const value = text.slice(bar + 1);
    return value === '' ? null : value;
}

/**
 * How the viewer named a case (or an appeal): by its raw id, or by a withheld row's handle they were given. Only a handle
 * reaches the withheld view or acts from it: a raw id the viewer reads withheld is the ONE 404, in the reads and in the
 * writers alike, so an id held from elsewhere (a fine's ledger line) never confirms the case or joins it to a register row.
 */
export type CaseNamedBy = 'id' | 'handle';

/**
 * A case target as a request names it: its id, or a withheld row's handle, opened here for this org and this member only.
 * A handle that does not open (forged, expired, another org's or another viewer's) is the ONE 404 in the missing case's
 * words (lib/db/hrCases.ts CASE_WORDS.notFound); an id passes through untouched for the writer's own checks. `by` goes to
 * the writer, where caseAccess decides and a withheld answer stands only for a handle.
 */
export function caseTargetOf(organizationId: string, actorUserId: number | undefined, raw: unknown): { caseId: unknown; by: CaseNamedBy } {
    if (!isCaseHandle(raw)) return { caseId: raw, by: 'id' };
    const opened = openCaseHandle({ organizationId, userId: actorUserId ?? 0 }, 'case', raw);
    if (opened === null || !isPeopleUuid(opened)) {
        throw new RenderableDenial(PEOPLE_CASE_GONE, {
            auditEvent: 'hr.case.not_found', outcome: 'denied', clientCode: 'CASE_NOT_FOUND', httpStatus: 404,
            fields: { fn: 'caseTarget', organizationId, userId: actorUserId },
        });
    }
    return { caseId: opened.toLowerCase(), by: 'handle' };
}

/** caseTargetOf's id alone. */
export const caseTarget = (organizationId: string, actorUserId: number | undefined, raw: unknown): unknown =>
    caseTargetOf(organizationId, actorUserId, raw).caseId;

/** A withheld row's handle maker for one viewer (what the readers pass down to their projections). */
export type CaseHandleSealer = (kind: CaseHandleKind, value: string) => string;
export const handleSealerFor = (viewer: CaseHandleViewer, nowMs?: number): CaseHandleSealer =>
    (kind, value) => sealCaseHandle(viewer, kind, value, nowMs ?? Date.now());
