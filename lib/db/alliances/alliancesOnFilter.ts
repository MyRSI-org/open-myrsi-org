// The Alliances switch as a filter on an embedded `organizations`: an org that switched Alliances off leaves other orgs'
// Directory, and Our face's counts leave it out the same way, in SQL, so the counts and the keyset page agree. An absent
// switch is ON (`alliances` is defaultOn, lib/modules.ts). Used with `organizations!inner(id)` in the select and `{
// referencedTable: 'organizations' }` (the idiom of lib/db/console.ts).
export const ALLIANCES_ON_FILTER = 'features->alliances->>enabled.is.null,features->alliances->>enabled.neq.false';
export const ALLIANCES_ON_EMBED = 'organizations!inner(id)';
