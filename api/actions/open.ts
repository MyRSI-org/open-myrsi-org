// This edition's own actions. On the hosted service the game's lists are kept by its operator, and there is no upgrade to tell of; here
// both are the admins'. Gated in api/services.ts like every other `admin:` action, and refused to clients by name.
import { catalogueLists, startFetchingLists } from '../../lib/catalogueLists.js';
import { deleteEntry, listEntries, mergeEntries, repairShips, restoreMarketCategories, saveEntry } from '../../lib/listEntries.js';
import { finishTheRest } from '../../lib/setup/startUp.js';
import { putUpgradeNotesAway, readUpgradeNotes } from '../../lib/upgradeNotes.js';

interface EntryPayload { userId: number; list?: unknown; search?: unknown; from?: unknown; id?: unknown; keepId?: unknown; values?: unknown }
export const openActions = {
    'admin:catalogue_lists': () => catalogueLists(),
    'admin:fetch_catalogue_lists': () => startFetchingLists(finishTheRest),
    'admin:list_entries': ({ list, search, from }: EntryPayload) => listEntries(list, search, from),
    'admin:save_list_entry': ({ userId, list, id, values }: EntryPayload) => saveEntry(userId, list, id, values),
    'admin:delete_list_entry': ({ userId, list, id }: EntryPayload) => deleteEntry(userId, list, id),
    'admin:merge_list_entries': ({ userId, list, keepId, id }: EntryPayload) => mergeEntries(userId, list, keepId, id),
    'admin:repair_ships': ({ userId }: EntryPayload) => repairShips(userId),
    'admin:restore_market_categories': ({ userId }: EntryPayload) => restoreMarketCategories(userId),
    'admin:upgrade_notes': () => readUpgradeNotes(),
    'admin:put_upgrade_notes_away': async ({ userId }: { userId: number }) => { await putUpgradeNotesAway(userId); return { success: true }; },
};
export const OPEN_ACTION_NAMES: readonly string[] = Object.freeze(Object.keys(openActions));
