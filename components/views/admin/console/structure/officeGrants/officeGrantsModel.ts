/**
 * What offices carry: the console page's rules, pure, so the blocks and the tests read the same functions.
 *
 * Nothing here decides who may do what: the server's policy writer, its preview and the office writer are the guards
 * (lib/db/officeGrantPolicy.ts, lib/db/government/structure.ts), and every refusal is shown in their words. What lives
 * here is what the page OFFERS, mirrored from those rules so nobody is shown a choice the save would refuse:
 *
 *   - an office never grants a never-grantable or retired name, so neither is ever offered (lib/officeGrants.ts);
 *   - the delegation rule: a name may be TURNED ON for offices (the policy) or ADDED to an office only when the editor's
 *     ROLE holds it exactly, or the editor holds the org's system Admin role by id; taking a name away is always open;
 *   - an office picks only from the released list; a name it carries that is no longer released gives nothing, and can
 *     still be removed.
 */
import { NEVER_OFFICE_GRANTABLE, OFFICE_GRANT_MAX, OFFICE_POLICY_RELEASED_MAX, isNeverOfficeGrantable } from '../../../../../../lib/officeGrants';
import { isRetiredPermission } from '../../../../../../lib/retiredPermissions';
import type {
    CataloguedPermission, OfficeGrantChangePreviewRead, OfficeGrantsEditorOffice, OfficeGrantsEditorRead, OfficePolicyPreviewRead, OfficePolicyRead,
} from '../../../../../../lib/officeGrantContracts';

export { OFFICE_GRANT_MAX, OFFICE_POLICY_RELEASED_MAX, NEVER_OFFICE_GRANTABLE };

/** Who is editing, as the delegation rule reads them: their ROLE's grants exactly, and whether they hold the system Admin role (by id). */
export interface EditorHolds {
    editorIsAdmin: boolean;
    /** The editor's role grants, exactly (never what an office gave them). Null while unknown: only removals are offered. */
    roleGrants: ReadonlySet<string> | null;
}

/** An office may ever confer it: not on the never list, not retired. */
export const isGrantableName = (name: string): boolean => !isNeverOfficeGrantable(name) && !isRetiredPermission(name);

/** May this editor put `name` in front of offices (turn it on, or add it to an office)? The server's delegation rule, as an offer. */
export function mayHandOut(name: string, holds: EditorHolds): boolean {
    if (!isGrantableName(name)) return false;
    if (holds.editorIsAdmin) return true;
    return holds.roleGrants !== null && holds.roleGrants.has(name);
}

/** The catalogue's words for a permission, else its name. */
export const wordsFor = (p: { name: string; label?: string | null; description?: string | null }): string =>
    (p.label?.trim() || p.description?.trim() || p.name);

export interface PolicyDraft {
    grantsEnabled: boolean;
    released: readonly string[];
}

const setKey = (names: readonly string[]): string => [...new Set(names)].sort().join('\n');

/** Does the draft differ from what is stored? */
export const policyChanged = (stored: PolicyDraft, draft: PolicyDraft): boolean =>
    stored.grantsEnabled !== draft.grantsEnabled || setKey(stored.released) !== setKey(draft.released);

/** One key for a draft, so a preview is matched to the draft it was asked for. */
export const policyKey = (d: PolicyDraft): string => `${d.grantsEnabled ? 'on' : 'off'}|${setKey(d.released)}`;

/**
 * The names a save would turn ON for offices (the server's rule): released while the switch is on, where before they
 * were not on (switched off, or not released).
 */
export function namesTurnedOn(stored: PolicyDraft, draft: PolicyDraft): string[] {
    if (!draft.grantsEnabled) return [];
    const wasOn = new Set(stored.grantsEnabled ? stored.released : []);
    return draft.released.filter((n) => !wasOn.has(n));
}

/** Of the names a save would turn on, the ones this editor may not hand out (the server's 403, said before the click). */
export const turnOnRefused = (stored: PolicyDraft, draft: PolicyDraft, holds: EditorHolds): string[] =>
    namesTurnedOn(stored, draft).filter((n) => !mayHandOut(n, holds));

/**
 * The catalogue as the released list's picker offers it: never a never-grantable or retired name; a name already in
 * the draft is listed (to take away); any other only when this editor may hand it out.
 */
export function releaseOffer(catalogue: readonly CataloguedPermission[], draft: readonly string[], holds: EditorHolds): CataloguedPermission[] {
    const inDraft = new Set(draft);
    return catalogue.filter((p) => isGrantableName(p.name) && (inDraft.has(p.name) || mayHandOut(p.name, holds)));
}

export interface PermissionGroup {
    key: string;
    label: string;
    perms: CataloguedPermission[];
}

/** The roles editor's grouping: by catalogue category, in catalogue order, "General" for none; filtered by name, words or group. */
export function groupPermissions(list: readonly CataloguedPermission[], filter = ''): PermissionGroup[] {
    const q = filter.trim().toLowerCase();
    const out: PermissionGroup[] = [];
    const index = new Map<string, PermissionGroup>();
    for (const p of list) {
        const label = p.category?.trim() || 'General';
        if (q && ![p.name, p.label ?? '', label].some((v) => v.toLowerCase().includes(q))) continue;
        let g = index.get(label);
        if (!g) {
            g = { key: label.toLowerCase(), label, perms: [] };
            index.set(label, g);
            out.push(g);
        }
        g.perms.push(p);
    }
    return out;
}

/** The two lists of a change: what it adds and what it takes away, each sorted. */
export function nameDiff(base: readonly string[], draft: readonly string[]): { added: string[]; removed: string[] } {
    const b = new Set(base);
    const d = new Set(draft);
    return { added: [...d].filter((n) => !b.has(n)).sort(), removed: [...b].filter((n) => !d.has(n)).sort() };
}

/**
 * The office read again under an open draft: the editor's OWN change, made against the list it loaded, carried onto what
 * the office carries now, so a name another editor added or took off in between stays as they left it and an older draft
 * never undoes it (the save then sends the new list as its base). `moved` says the office changed in some other way than
 * this draft did: false when nothing changed, or when it moved exactly as the draft did (this editor's own save read back,
 * or the same change made elsewhere), so there is nothing to tell the editor.
 */
export function rebaseDraft(loaded: readonly string[], draft: readonly string[], now: readonly string[]): { draft: string[]; moved: boolean } {
    const theirs = nameDiff(loaded, now);
    if (theirs.added.length + theirs.removed.length === 0) return { draft: [...draft], moved: false };
    const own = nameDiff(loaded, draft);
    const takenOff = new Set(own.removed);
    const added = new Set(own.added);
    const next = [...now.filter((n) => !takenOff.has(n)), ...draft.filter((n) => added.has(n) && !now.includes(n))];
    const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((n, i) => n === b[i]);
    return { draft: next, moved: !(same(own.added, theirs.added) && same(own.removed, theirs.removed)) };
}

/** What one named permission does on an office now. */
export type NamedState = 'gives' | 'off' | 'not_released' | 'never';

/**
 * A name an office carries: it gives (released, and offices grant here now), it would give once offices grant again
 * (released, switch or Government off), it gives nothing (not on the released list), or it can never be given (a
 * never-grantable name a legacy office still carries: every preview and save refuses it until it is taken off).
 */
export function namedState(name: string, editor: Pick<OfficeGrantsEditorRead, 'grantsEnabled' | 'governmentOn' | 'released'>): NamedState {
    if (!isGrantableName(name)) return 'never';
    if (!editor.released.some((p) => p.name === name)) return 'not_released';
    return editor.grantsEnabled && editor.governmentOn ? 'gives' : 'off';
}

/**
 * A count of what a list holds, said as what is there ("5 on the list", "1 permission"); the cap only once it is close
 * (within 5), where it starts to matter ("60 of 64 on the list").
 */
export function countWords(n: number, max: number, unit: { one: string; many: string }): string {
    return n >= max - 5 ? `${n} of ${max} ${unit.many}` : `${n} ${n === 1 ? unit.one : unit.many}`;
}
/** "You changed 1 thing", "You changed 3 things", "Nothing changed yet" (the roles editor's words). */
export const changedWords = (n: number): string => (n === 0 ? 'Nothing changed yet' : n === 1 ? 'You changed 1 thing' : `You changed ${n} things`);

/** The Save button's words: "Save · affects 2" once the preview has said who, else "Save" (the roles editor's words). */
export const saveWords = (affected: number | null): string => (affected === null ? 'Save' : `Save · affects ${affected}`);

export const ON_THE_LIST = Object.freeze({ one: 'on the list', many: 'on the list' });
export const CHOSEN = Object.freeze({ one: 'chosen', many: 'chosen' });
export const PERMISSIONS = Object.freeze({ one: 'permission', many: 'permissions' });

/**
 * The released names an office's editor offers for adding: released, grantable, not already on the office, and only
 * those this editor may hand out (the delegation rule at the office writer).
 */
export function officeOffer(editor: Pick<OfficeGrantsEditorRead, 'released'>, draft: readonly string[], holds: EditorHolds): CataloguedPermission[] {
    const on = new Set(draft);
    return editor.released.filter((p) => !on.has(p.name) && mayHandOut(p.name, holds));
}

/** One key for an office's draft list, for matching its preview. */
export const officeKey = (officeId: number, names: readonly string[]): string => `${officeId}|${setKey(names)}`;

/** Every live office the read lists, in branch order then unbranched. */
export const allOffices = (editor: Pick<OfficeGrantsEditorRead, 'branches' | 'unbranched'>): OfficeGrantsEditorOffice[] =>
    [...editor.branches.flatMap((b) => b.offices), ...editor.unbranched];

/** The office an address item names, or null (not a positive id, or not a live office in the read). */
export function officeOfItem(editor: Pick<OfficeGrantsEditorRead, 'branches' | 'unbranched'>, item: string | null): OfficeGrantsEditorOffice | null {
    if (item === null || !/^[1-9]\d{0,9}$/.test(item)) return null;
    const id = Number(item);
    return allOffices(editor).find((o) => o.id === id) ?? null;
}

/** Would the office be a seat with power after the save (naming a grantable permission makes it one)? */
export const apexAfter = (office: Pick<OfficeGrantsEditorOffice, 'apexByPowers'>, draft: readonly string[]): boolean =>
    office.apexByPowers || draft.some(isGrantableName);

/** "Approve withdrawals and Run the armoury", "A, B and 2 more": a short list of words. */
export function wordsList(words: readonly string[], shown = 3): string {
    const head = words.slice(0, shown);
    const more = words.length - head.length;
    const list = more > 0 ? [...head, `${more} more`] : head;
    if (list.length <= 1) return list[0] ?? '';
    return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

// ── Words and landers (the reads, landed only in the shape the page draws; anything else is a failed read) ──────────

/** Where authority comes from, in plain words: the page's one opening line. */
export const OFFICE_GRANTS_INTRO = 'An office can give whoever holds it permissions on top of their role: they arrive with the seat and end with it.';

/** A 409 STALE_PREVIEW on the policy save: it was read again and the draft previewed against it. */
export const STALE_POLICY_WORDS = 'The policy changed while you were editing. It has been read again: check what your change does now, then save.';

/** The office save's kept-name 409 (STALE_PREVIEW): the office was read again. */
export const OFFICE_STALE_WORDS = 'The office changed while you were editing. It has been read again: check your change, then save.';

/**
 * What one named permission does on an office now, in words: the office record's own words (In force, Not in force), and
 * why where the reader can act on it.
 */
export const NAMED_TAG: Readonly<Record<NamedState, { words: string; tone: 'ok' | 'mute' | 'warn' | 'risk' }>> = Object.freeze({
    gives: { words: 'In force', tone: 'ok' },
    off: { words: 'Not in force', tone: 'mute' },
    not_released: { words: 'Not in force: not on the list offices may give', tone: 'warn' },
    never: { words: 'Can never be given: take it off to save', tone: 'risk' },
});

/** A seat's own power, as the office record words it (powers are the office's, edited with the office itself). */
export const SEAT_POWER_ROWS: ReadonlyArray<{ key: 'propose' | 'vote' | 'veto' | 'call' | 'issue'; icon: string; words: string }> = Object.freeze([
    { key: 'propose', icon: 'fa-pen-nib', words: 'Proposes bills' },
    { key: 'vote', icon: 'fa-check-to-slot', words: 'Votes on bills' },
    { key: 'veto', icon: 'fa-ban', words: 'Vetoes bills' },
    { key: 'call', icon: 'fa-bullhorn', words: 'Calls elections' },
    { key: 'issue', icon: 'fa-gavel', words: 'Issues orders' },
]);

export function landPolicy(raw: unknown): OfficePolicyRead | null {
    const r = raw as Partial<OfficePolicyRead> | null;
    if (!r || typeof r !== 'object') return null;
    if (typeof r.grantsEnabled !== 'boolean' || typeof r.governmentOn !== 'boolean' || typeof r.baseVersion !== 'string') return null;
    if (!Array.isArray(r.released) || !r.released.every((n) => typeof n === 'string')) return null;
    return { grantsEnabled: r.grantsEnabled, released: [...r.released], baseVersion: r.baseVersion, governmentOn: r.governmentOn };
}

export function landPolicyPreview(raw: unknown): OfficePolicyPreviewRead | null {
    const r = raw as Partial<OfficePolicyPreviewRead> | null;
    if (!r || typeof r !== 'object' || typeof r.baseVersion !== 'string' || typeof r.governmentOn !== 'boolean') return null;
    if (!Array.isArray(r.members) || typeof r.saturated !== 'boolean') return null;
    return r as OfficePolicyPreviewRead;
}

export function landEditor(raw: unknown): OfficeGrantsEditorRead | null {
    const r = raw as Partial<OfficeGrantsEditorRead> | null;
    if (!r || typeof r !== 'object') return null;
    if (typeof r.grantsEnabled !== 'boolean' || typeof r.governmentOn !== 'boolean' || typeof r.saturated !== 'boolean') return null;
    if (!Array.isArray(r.released) || !Array.isArray(r.branches) || !Array.isArray(r.unbranched) || !r.labels || typeof r.labels !== 'object') return null;
    const okOffice = (o: unknown) => {
        const x = o as { id?: unknown; name?: unknown; named?: unknown };
        return typeof x?.id === 'number' && typeof x.name === 'string' && Array.isArray(x.named);
    };
    if (!r.branches.every((b) => b && Array.isArray(b.offices) && b.offices.every(okOffice)) || !r.unbranched.every(okOffice)) return null;
    return r as OfficeGrantsEditorRead;
}

export function landChange(raw: unknown): OfficeGrantChangePreviewRead | null {
    const r = raw as Partial<OfficeGrantChangePreviewRead> | null;
    if (!r || typeof r !== 'object' || typeof r.officeId !== 'number' || typeof r.live !== 'boolean') return null;
    if (typeof r.seated !== 'number' && r.seated !== null) return null;
    if (!Array.isArray(r.members) || typeof r.saturated !== 'boolean') return null;
    return r as OfficeGrantChangePreviewRead;
}
