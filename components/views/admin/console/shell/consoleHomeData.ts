import type { ConsoleBlock, ConsoleHome, NeedsHumanItem, NeedsHumanKind } from '../../../../../types';
import { isConsolePageId, isConsoleAreaId } from '../../../../../lib/adminConsole/pages';
import { isSetupDecisionKey } from '../../../../../lib/adminConsole/setupDecisions';

/**
 * `console_home` as the console lands it: every part in the shape the server writes, or the whole body
 * refused — a body that is not one is "Couldn't read this.", never a guessed home. Each block inside
 * stays `ok | unavailable`, so one failed card never blanks the others.
 */
const NEEDS_KINDS: readonly NeedsHumanKind[] = ['over_capacity', 'ban_appeals', 'zero_holder_permissions', 'terms_unpublished', 'setup'];

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isTimeOrNull = (v: unknown): boolean => v === null || (typeof v === 'string' && Number.isFinite(Date.parse(v)));
const isBlock = (b: unknown): b is ConsoleBlock<unknown> => {
    if (!b || typeof b !== 'object') return false;
    const s = (b as { state?: unknown }).state;
    return s === 'unavailable' || (s === 'ok' && 'data' in b);
};

function isNeedsItem(v: unknown): v is NeedsHumanItem {
    if (!v || typeof v !== 'object') return false;
    const r = v as Record<string, unknown>;
    switch (r.kind) {
        case 'over_capacity': return isCount(r.members) && isCount(r.limit) && isTimeOrNull(r.writesStopAt);
        case 'ban_appeals': return isCount(r.count) && isTimeOrNull(r.oldestAt);
        case 'zero_holder_permissions': return isCount(r.count);
        case 'terms_unpublished': return isCount(r.clients);
        case 'setup': return isCount(r.answered) && isCount(r.total);
        default: return false;
    }
}

function isSetupBlock(b: unknown): boolean {
    if (!isBlock(b)) return false;
    if (b.state === 'unavailable') return true;
    const d = b.data as Record<string, unknown> | null;
    if (!d || typeof d.release !== 'string' || !isCount(d.answered) || !isCount(d.total) || !Array.isArray(d.rows)) return false;
    return d.rows.every((row) => !!row && typeof row === 'object'
        && isSetupDecisionKey((row as { key?: unknown }).key)
        && typeof (row as { answered?: unknown }).answered === 'boolean'
        && isBlock((row as { facts?: unknown }).facts));
}

export function landConsoleHome(raw: unknown): ConsoleHome | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    if (!Array.isArray(r.pages) || !r.pages.every(isConsolePageId)) return null;
    const nh = r.needsHuman as Record<string, unknown> | undefined;
    if (!nh || !Array.isArray(nh.items) || !Array.isArray(nh.unavailable)) return null;
    if (!nh.items.every(isNeedsItem)) return null;
    if (!nh.unavailable.every((k) => (NEEDS_KINDS as readonly unknown[]).includes(k))) return null;
    if (!r.areas || typeof r.areas !== 'object') return null;
    for (const [area, block] of Object.entries(r.areas as Record<string, unknown>)) {
        if (!isConsoleAreaId(area) || !isBlock(block)) return null;
    }
    if (r.counts !== undefined && !isBlock(r.counts)) return null;
    if (r.setup !== undefined && !isSetupBlock(r.setup)) return null;
    return raw as ConsoleHome;
}
