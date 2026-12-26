/**
 * Intelligence: who is reading, as every Intelligence read sees them. ONE rule, read by the server's readers
 * (lib/db/intel/reads/**) and by the client (its mirror), so the two can never disagree about who clears what.
 *
 *   - level:  the reader's clearance level (security_clearances.level through their clearance), 0 when they have none;
 *   - held:   the limiting markers they hold (safe integers only: anything else is dropped, which can only narrow);
 *   - bypass: `intel:manage` ALONE reads every level and caveat.
 *   - board: the request board's readers, `request:dispatch` or `request:triage`: only they see the positive half of
 *     the assessment (CLEAR, TRUSTED) and decision records.
 *
 * A thing a reader may see carries a level and a set of markers. They clear it when they bypass, when it is their own
 * (the filer of a record, the issuer of an advisory, the author of a bulletin, the poster of a task: the SQL's rule in
 * intel_index_page), or when its level is at or below theirs and they hold EVERY one of its markers. A marker that is not
 * a safe integer (a NULL in a stored array) is one nobody holds.
 *
 * Plain module: no React, no database.
 */

import { permissionSatisfied } from './permissionImplications.js';

/** Postgres int4: a level past it would overflow a filter (lib/db/intel.ts INT4_MAX). */
const INT4_MAX = 2147483647;

/** The request board, for the assessment's positive half and decision records. */
export const INTEL_BOARD_PERMS: readonly string[] = Object.freeze(['request:dispatch', 'request:triage']);

/** The one permission that reads every level and caveat. */
export const INTEL_BYPASS_PERM = 'intel:manage';

export interface IntelReader {
    /** The reader's member id (their own records are always theirs to read). Null: nobody's. */
    readonly id: number | null;
    readonly level: number;
    readonly held: readonly number[];
    readonly bypass: boolean;
    readonly board: boolean;
}

export interface IntelReaderSource {
    id?: number | null;
    permissions?: readonly string[] | null;
    clearanceLevel?: { level?: number | null } | null;
    limitingMarkers?: ReadonlyArray<{ id?: unknown } | null | undefined> | null;
}

const isSafeId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);

/** A level as the ladder reads it: a whole number from 0 to int4's top. Anything else is 0. */
export function levelOf(v: unknown): number {
    const n = Math.floor(Number(v));
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.min(n, INT4_MAX);
}

/** Does this permission list read every level (intel:manage, exactly; never admin:access)? */
export function intelBypasses(permissions: readonly string[] | null | undefined): boolean {
    return Array.isArray(permissions) && permissions.includes(INTEL_BYPASS_PERM);
}

/** Is this a request board reader (request:dispatch or request:triage)? */
export function intelBoardReader(permissions: readonly string[] | null | undefined): boolean {
    return INTEL_BOARD_PERMS.some((p) => permissionSatisfied(permissions ?? [], p));
}

/** The reader a member is. Absent fields are the narrowest answer (level 0, nothing held, no bypass, off the board). */
export function intelReaderOf(user: IntelReaderSource | null | undefined): IntelReader {
    const held = [...new Set((user?.limitingMarkers ?? []).map((m) => m?.id).filter(isSafeId))].sort((a, b) => a - b);
    return Object.freeze({
        id: isSafeId(user?.id) && (user?.id as number) > 0 ? (user?.id as number) : null,
        level: levelOf(user?.clearanceLevel?.level),
        held: Object.freeze(held),
        bypass: intelBypasses(user?.permissions),
        board: intelBoardReader(user?.permissions),
    });
}

/** What a thing draws on: its classification level and its limiting markers. */
export interface IntelDraws {
    readonly level: number | null | undefined;
    readonly markers: ReadonlyArray<unknown> | null | undefined;
}

/** Does the reader clear a level and every marker (no ownership leg: a line, a row, an override)? */
export function clearsDraws(reader: IntelReader, draws: IntelDraws): boolean {
    if (reader.bypass) return true;
    if (levelOf(draws.level) > reader.level) return false;
    const held = new Set(reader.held);
    return (draws.markers ?? []).every((m) => isSafeId(m) && held.has(m));
}

/** Does the reader clear a thing that has an owner (a record's filer, an advisory's issuer, a bulletin's author)? */
export function clearsOwned(reader: IntelReader, thing: IntelDraws & { readonly ownerId: number | null | undefined }): boolean {
    if (reader.bypass) return true;
    if (reader.id !== null && thing.ownerId === reader.id) return true;
    return clearsDraws(reader, thing);
}
