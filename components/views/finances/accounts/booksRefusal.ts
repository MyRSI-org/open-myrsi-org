import type { RoleDetails, RolePermissionsPreview } from '../../../../types';
import { SET_CHANGED_WORDS, refusalBody, refusalCode, refusalWords } from '../../admin/console/people/refusal';
import { namesSentence, permissionLabel } from '../../admin/console/people/peopleModel';
import type { Preset } from './accountsModel';

/**
 * 1m — what stands between a preset choice and its save, in the roles editor's own words. Pure (no React), so the card
 * and the tests read one table.
 */
/** The roles editor's sentences (admin/console/people/SetEditor.tsx), so one refusal reads the same in both places. */
const ZERO_HOLDER_FALLBACK = 'A permission would be left with nobody. Give it to another permission set first.';
const zeroHolderWords = (perms: ReadonlyArray<{ name: string; description?: string | null }>): string => (perms.length > 0
    ? `Nobody else would have ${namesSentence(perms.slice(0, 3).map(permissionLabel), Math.max(0, perms.length - 3))}. Give it to another permission set first.`
    : ZERO_HOLDER_FALLBACK);
const TIER_WORDS = 'This change would put the set at or above your own, so it can’t be saved by you.';
const notHeldWords = (labels: readonly string[]): string =>
    `You can’t give a permission your own set doesn’t have: ${namesSentence(labels.slice(0, 3), Math.max(0, labels.length - 3))}.`;

export type Refusal = { words: string; stale: boolean };


/** What the preview says before any save: stale, refused, or nothing in the way. Pure, for the tests. */
export function previewRefusal(details: Pick<RoleDetails, 'baseVersion' | 'allPermissions'>, preview: RolePermissionsPreview, to: Preset): Refusal | null {
    // The set moved between the read and the preview: grants built from the old set must not be saved at the new version.
    if (preview.baseVersion !== details.baseVersion) return { words: SET_CHANGED_WORDS, stale: true };
    if (preview.escalation.refused) {
        if (preview.escalation.reason === 'tier') return { words: TIER_WORDS, stale: false };
        const label = (name: string) => permissionLabel((details.allPermissions ?? []).find((p) => p.name === name) ?? { name });
        return { words: notHeldWords(preview.escalation.permissions.map(label)), stale: false };
    }
    if (preview.zeroHolder.refused) return { words: zeroHolderWords(preview.zeroHolder.permissions), stale: false };
    if (to !== 'open_books' && preview.impliedNoChange.some((x) => x.permission === 'finance:view')) {
        return { words: 'The Member set reads the ledger through another of its permissions. Change it in the roles editor.', stale: false };
    }
    return null;
}

/** A refused save, in the roles editor's words. */
export function saveRefusal(err: unknown): Refusal {
    const code = refusalCode(err);
    if (code === 'STALE_PREVIEW') return { words: SET_CHANGED_WORDS, stale: true };
    if (code === 'ZERO_HOLDER') {
        const lost = refusalBody(err)?.permissions;
        return { words: zeroHolderWords(Array.isArray(lost) ? lost as Array<{ name: string; description?: string | null }> : []), stale: false };
    }
    return { words: refusalWords(err, 'Not saved. Try again.'), stale: false };
}
