// Retired permissions: names that gate nothing any more but stay in the database for a rollback.
//
// A permission is retired when the power it named moved somewhere else. Its catalogue row and every role's grant of it
// are KEPT, so a v15 rollback finds them exactly as they were, but nothing in v16 reads it:
//   - the roles editor hides it from the catalogue and from a role's list, and a save neither shows nor removes
//     it (lib/db/rolesEditor.ts); ADDING one is refused by the save and by the escalation check
//     (lib/db/users.ts).
//   - the seeder's "Admin gets every row" skips it (lib/db/seeder.ts), and so does Repair's Admin sync
//     (lib/db/system.ts repairDatabase);
//   - it is refused as a notice audience: `{ permission }` naming one reaches nobody and says so in the log
//     (lib/db/notificationAudience.ts; tests/notifyPermissionLiterals.test.ts holds every literal off this list);
//   - a government position write STRIPS it rather than refusing (the legacy console still sends it), and the founding
//     templates write `[]` (lib/db/government/structure.ts, internal.ts GOVERNMENT_TEMPLATES);
//   - an office never confers one (lib/officeGrants.ts effectiveOfficeGrants).
//
// Seats carry their powers in every government from deploy. Advisories are read on intel:view, so the old read permission
// gates nothing new.
//
// Pure: the server, the client and the tests share it.

/** Every retired permission, with what took its place (for the record; nothing reads the words). */
export const RETIRED_PERMISSIONS: Readonly<Record<string, string>> = Object.freeze({
    'gov:elected_official': 'a live seat that can propose, vote or veto',
    'gov:issue_orders': 'a live seat that can issue orders',
    'warrant:view': 'intel:view: advisories are read in Intelligence',
});

const RETIRED: ReadonlySet<string> = new Set(Object.keys(RETIRED_PERMISSIONS));

/** True when `permission` is retired: it gates nothing and is never shown, granted or used as an audience. */
export const isRetiredPermission = (permission: unknown): boolean => typeof permission === 'string' && RETIRED.has(permission);

/** `names` without the retired ones, in order. */
export const withoutRetired = <T extends string>(names: readonly T[]): T[] => names.filter((n) => !RETIRED.has(n));

/** The words a retired add is refused with (it names the permission: it is no longer shown anywhere). */
export function retiredRefusal(names: readonly string[]): string {
    const first = names[0] ?? '';
    return names.length > 1
        ? `${first} and ${names.length - 1} more are no longer used and can't be given to a role.`
        : `${first} is no longer used and can't be given to a role.`;
}

/**
 * What a role write stores: the requested names without the retired ones, plus every retired name the role already
 * holds (kept for a rollback, never removed by a save that cannot see it). Throws the refusal words when the request
 * ADDS a retired name the role does not hold.
 */
export function roleGrantsAfterSave(current: readonly string[], requested: readonly string[]): string[] {
    const added = requested.filter((p) => RETIRED.has(p) && !current.includes(p));
    if (added.length > 0) throw new Error(retiredRefusal(added));
    return [...new Set([...withoutRetired(requested), ...current.filter((g) => RETIRED.has(g))])];
}
