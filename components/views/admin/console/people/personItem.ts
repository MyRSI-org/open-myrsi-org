/**
 * A console item that names a person or a permission set: a positive integer as the address bar carries it
 * (`?view=admin&page=people.members&item=42`). Anything else is not an id, and the page shows its list.
 */
export function idOfItem(item: string | null): number | null {
    if (item === null || !/^[1-9][0-9]{0,9}$/.test(item)) return null;
    const n = Number(item);
    return Number.isSafeInteger(n) ? n : null;
}

/** The Bans page's issue panel for one person: `item=ban-42`. */
export const BAN_ITEM_PREFIX = 'ban-';
export function banTargetOfItem(item: string | null): number | null {
    if (item === null || !item.startsWith(BAN_ITEM_PREFIX)) return null;
    return idOfItem(item.slice(BAN_ITEM_PREFIX.length));
}
