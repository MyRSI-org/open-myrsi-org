import type { WindowTone } from '../../../shared/ui/surface/WindowRail';
import { BULLETIN_UPDATE_EVENT } from '../../../../lib/intelRealtime';
import type { IntelBulletinRow, IntelBulletinSeverity } from '../../../../lib/intelReads';
import { landBulletins } from '../intelScreensModel';
import { useIntelRead } from '../useIntelRead';

/**
 * The live bulletins as the Index's strip and the hub read them: ONE read and the words and hues each severity wears. Pure
 * apart from the read hook.
 */
export const BULLETIN_SEVERITY: Readonly<Record<IntelBulletinSeverity, { word: string; tone: WindowTone; chip: string }>> = {
    hostile: { word: 'Hostile', tone: 'risk', chip: 'border-risk/40 text-risk' },
    caution: { word: 'Caution', tone: 'caution', chip: 'border-caution/40 text-caution' },
    watch: { word: 'Watch', tone: 'warn', chip: 'border-warn/40 text-warn' },
};

/** The first page of live bulletins read (the strip shows three of them, the hub all it can rank). */
export const LIVE_READ = 25;
const BULLETIN_EVENTS = { events: [BULLETIN_UPDATE_EVENT] } as const;

/** The live bulletins this reader clears, and whether more stand behind the first page. */
const landLive = (data: unknown): { rows: IntelBulletinRow[]; more: boolean } | null => {
    const rows = landBulletins(data);
    return rows ? { rows, more: typeof (data as { intelBulletinsNext?: unknown }).intelBulletinsNext === 'string' } : null;
};

/** The live bulletins this reader clears (the strip's and the hub's one read), and whether more stand behind the first page. */
export function useLiveBulletins() {
    return useIntelRead(`intel_bulletins&state=live&limit=${LIVE_READ}`, landLive, BULLETIN_EVENTS);
}
