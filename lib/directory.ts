/**
 * THE one definition of "in this org" for every member list and count: the directory, the unit
 * rosters and every count read from them.
 *
 * A Client is not a member, and the Client is the system Client ROLE ID (lib/clientTier.ts; memory
 * "role-tier-and-client-boundary"), never a role name. Only while that id is not known (a boot behind
 * a failed orgMeta read) does the permission-derived tier stand in, the same fallback isClientTier
 * already applies to the product switch. A departed row (soft-deleted, `deletedAt` set) is out.
 *
 * A list shape, not a boundary: the server decides which rows a viewer receives at all.
 */
import { isClientTier } from './clientTier.js';

/** What the predicate reads. A User satisfies it; `deletedAt` rides only on rows that carry it. */
export interface DirectoryCandidate {
    roleId?: number | null;
    role?: string | null;
    deletedAt?: string | null;
}

export interface DirectoryContext {
    /** The org's system Client role id (`orgMeta.clientRoleId`); null / absent = not known. */
    clientRoleId?: number | null;
}

export function isDirectoryMember(u: DirectoryCandidate | null | undefined, ctx: DirectoryContext | null | undefined): boolean {
    if (!u) return false;
    if (u.deletedAt !== undefined && u.deletedAt !== null) return false;
    return !isClientTier(u, ctx);
}

/** The members among `users`, in their input order. */
export function directoryOf<T extends DirectoryCandidate>(users: readonly T[], ctx: DirectoryContext | null | undefined): T[] {
    return users.filter(u => isDirectoryMember(u, ctx));
}
