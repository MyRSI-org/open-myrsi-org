/**
 * The member search MemberPick and the console's Bring on share: the typed words in the shown name or the RSI handle, case
 * ignored. Never the rank, a specialty or an id: "J" finding a member whose rank is Major reads as a search that is broken.
 * An empty search finds everybody.
 */
export function nameOrHandleMatches(member: { name: string; rsiHandle?: string | null }, typed: string): boolean {
    const needle = typed.trim().toLowerCase();
    if (needle === '') return true;
    return member.name.toLowerCase().includes(needle) || (member.rsiHandle ?? '').toLowerCase().includes(needle);
}
