/**
 * External Tools' audience. `external_tools.audience` holds one value: `everyone`, or the name of one catalogue
 * permission. Never a tier: `user.role` is derived and gates nothing.
 *
 * The rule, read the same on the server and on the screen:
 *   - a Client sees no link, not even on `everyone` (`isClient` comes from the system Client ROLE ID, fail closed);
 *   - `everyone` is every other member; a permission reads through `permissionSatisfied`, the ladder included;
 *   - anything else (a tier word the uplift has not reached, an unknown word, a retired permission, two values) reads as
 *     editors only, so a missed run hides a link and never shows one;
 *   - a holder of `admin:config:tools` reads every link: the editor at Console › Links shares this read.
 *
 * Shared by both programs: its only imports are the two import-free permission leaves.
 */
import { permissionSatisfied } from './permissionImplications.js';
import { isRetiredPermission } from './retiredPermissions.js';

export const TOOL_AUDIENCE_EVERYONE = 'everyone';
/** Who edits links, and who reads the ones nobody else can. */
export const TOOL_EDITOR_PERMISSION = 'admin:config:tools';

export const TOOL_AUDIENCE_EVERYONE_WORDS = 'Everyone';
export const TOOL_AUDIENCE_EDITORS_WORDS = 'Link editors only';
/** Home's tile says one of two things (canvas 27g): a member reading Home never reads a permission's name or words. */
export const TOOL_TILE_EVERYONE_WORDS = 'EVERYONE';
export const TOOL_TILE_LIMITED_WORDS = 'OFFICERS ONLY';

/** A catalogue permission's shape. A tier word (`Member`) and free text never pass it. */
const PERMISSION_SHAPE = /^[a-z][a-z0-9_]*(?::[a-z0-9_]+)+$/;

export type ToolAudience =
    | { kind: 'everyone' }
    | { kind: 'permission'; permission: string }
    | { kind: 'editors' };

/** What a stored audience says. One clean value or `editors`: there is no other reading. */
export function readToolAudience(stored: unknown): ToolAudience {
    if (!Array.isArray(stored) || stored.length !== 1) return { kind: 'editors' };
    const word: unknown = stored[0];
    if (word === TOOL_AUDIENCE_EVERYONE) return { kind: 'everyone' };
    if (typeof word === 'string' && PERMISSION_SHAPE.test(word) && !isRetiredPermission(word)) return { kind: 'permission', permission: word };
    return { kind: 'editors' };
}

/** Does this link's audience name someone holding `permissions`? The audience alone, no editor's reach: what a member's Home draws. */
export function toolReaches(stored: unknown, permissions: readonly string[] | null | undefined): boolean {
    const audience = readToolAudience(stored);
    if (audience.kind === 'everyone') return true;
    return audience.kind === 'permission' && permissionSatisfied(permissions, audience.permission);
}

export interface ToolViewer {
    permissions: readonly string[] | null | undefined;
    /** On the system Client role, or in an org whose Client role cannot be placed (`isClientCaller`). */
    isClient: boolean;
}

/** May this viewer read this link at all? The server's rule. */
export function toolVisibleTo(stored: unknown, viewer: ToolViewer): boolean {
    if (viewer.isClient) return false;
    return permissionSatisfied(viewer.permissions, TOOL_EDITOR_PERMISSION) || toolReaches(stored, viewer.permissions);
}

export type CleanToolAudience = { ok: true; audience: string[] } | { ok: false; refusal: string };

/**
 * What a writer stores, or the words it refuses in. The catalogue check is the writer's (this module reads nothing): a
 * permission name that passes here still has to be a row in `permissions`.
 */
export function cleanToolAudience(input: unknown): CleanToolAudience {
    if (!Array.isArray(input) || input.length !== 1 || typeof input[0] !== 'string') {
        return { ok: false, refusal: 'A link goes to everyone or to the holders of one permission.' };
    }
    const word = input[0];
    if (word === TOOL_AUDIENCE_EVERYONE) return { ok: true, audience: [word] };
    if (isRetiredPermission(word)) return { ok: false, refusal: `${word} is no longer used and can't be a link's audience.` };
    if (!PERMISSION_SHAPE.test(word)) return { ok: false, refusal: 'A link goes to everyone or to the holders of one permission.' };
    return { ok: true, audience: [word] };
}

/**
 * One permission as an audience, for the editor: the catalogue's words, its name if the catalogue could not say. The editors'
 * own permission always says the editors' words, so one audience never goes by two names.
 */
export function toolPermissionWords(permission: string, description?: string | null): string {
    if (permission === TOOL_EDITOR_PERMISSION) return TOOL_AUDIENCE_EDITORS_WORDS;
    return description?.trim() || permission;
}

/** The audience in words, for the editor (Console › Links): "Everyone", the editors' words, or the permission's (`wordsFor`). */
export function toolAudienceWords(stored: unknown, wordsFor?: (permission: string) => string | null | undefined): string {
    const audience = readToolAudience(stored);
    if (audience.kind === 'everyone') return TOOL_AUDIENCE_EVERYONE_WORDS;
    if (audience.kind === 'editors') return TOOL_AUDIENCE_EDITORS_WORDS;
    return toolPermissionWords(audience.permission, wordsFor?.(audience.permission));
}

/** The audience on Home's tile: everyone, or limited. Which permission is the editor's business. */
export function toolTileWords(stored: unknown): string {
    return readToolAudience(stored).kind === 'everyone' ? TOOL_TILE_EVERYONE_WORDS : TOOL_TILE_LIMITED_WORDS;
}

/**
 * The tier map, used once, by the uplift, widest tier first: holds Member, everyone; Dispatcher without Member, the dispatch
 * permission; Admin without either, the admin door; Client alone, the editors (today only they see such a link: no Client
 * has a door to the page).
 */
export const TOOL_TIER_AUDIENCE: ReadonlyArray<readonly [tier: string, audience: string]> = Object.freeze([
    Object.freeze(['Member', TOOL_AUDIENCE_EVERYONE] as const),
    Object.freeze(['Dispatcher', 'request:dispatch'] as const),
    Object.freeze(['Admin', 'admin:access'] as const),
    Object.freeze(['Client', TOOL_EDITOR_PERMISSION] as const),
]);

export type ToolTierMapping =
    /** Already one clean value: a second run lands here and writes nothing. */
    | { kind: 'clean' }
    /** The value to write. */
    | { kind: 'write'; audience: string }
    /** No tier and no clean value: left as it is, which reads as editors only, and reported. */
    | { kind: 'unread' };

export function toolAudienceFromTiers(stored: unknown): ToolTierMapping {
    if (readToolAudience(stored).kind !== 'editors') return { kind: 'clean' };
    if (!Array.isArray(stored)) return { kind: 'unread' };
    if (stored.length === 0) return { kind: 'write', audience: TOOL_EDITOR_PERMISSION };
    const hit = TOOL_TIER_AUDIENCE.find(([tier]) => stored.includes(tier));
    return hit ? { kind: 'write', audience: hit[1] } : { kind: 'unread' };
}
