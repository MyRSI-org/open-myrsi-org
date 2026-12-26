import { refusedDenial } from '../errors.js';

type WriteError = { code?: string; message?: string; details?: string } | null | undefined;

/** A write the database refused because the name is in use (23505), never a clash on the row's own id (the sequence behind the table). */
const isNameTaken = (error: WriteError): boolean =>
    !!error && error.code === '23505' && !/_pkey/.test(error.message ?? '') && !/^Key \(id\)/.test(error.details ?? '');

/**
 * Say a name already in use in plain words (409) in place of the caller's "Failed to ..." words. Call it after the write and
 * before handleSupabaseError. `noun` is what the name belongs to with its article ("a branch"); `rule` says where a name is
 * used once. The audit fields carry the org alone, never the name.
 */
export function throwIfNameTaken(error: WriteError, organizationId: string, noun: string, name: unknown, rule: string): void {
    if (!isNameTaken(error)) return;
    const shown = typeof name === 'string' && name.trim() ? ` called ${name.trim()}` : ' with that name';
    throw refusedDenial(`There is already ${noun}${shown}. ${rule}`, {
        auditEvent: 'write.name_taken.refused', httpStatus: 409, clientCode: 'NAME_TAKEN', fields: { organizationId },
    });
}
