// The live Marketplace work a viewer still has while the module is off for them. The asks are the browser's own (lib/marketplaceLiveWork.ts
// liveWorkAsks, contexts/MarketplaceLiveWorkContext.tsx), each answered by the reader its action reaches (marketplace:contracts,
// marketplace:report_desk, marketplace:my_reports) and folded by the same liveWorkFacts, so a gate the server answers from these facts equals the
// one the browser drew. A read that fails is not known (null), as it is in the browser: nothing is opened on it.
import { liveWorkAsks, liveWorkFacts, type LiveWorkAnswer, type LiveWorkFacts, type LiveWorkViewer } from '../../marketplaceLiveWork.js';
import { readContracts } from './reads/contracts.js';
import { myReports, reportDesk } from './moderation.js';
import { log as baseLog } from '../../log.js';

const log = baseLog.child({ module: 'db.marketplace.liveWork' });

/** The facts for this viewer, or every kind null (not asked) while the Marketplace is on for them. */
export async function marketplaceLiveWorkOf(organizationId: string, userId: number, viewer: LiveWorkViewer): Promise<LiveWorkFacts> {
    if (!organizationId) throw new Error('marketplaceLiveWorkOf: organizationId is required');
    const answers: LiveWorkAnswer[] = await Promise.all(liveWorkAsks(viewer).map(async (ask): Promise<LiveWorkAnswer> => {
        try {
            const raw = ask.kind === 'contracts'
                ? await readContracts(organizationId, userId, { scope: ask.payload.scope, band: ask.payload.band, limit: ask.payload.limit })
                : ask.kind === 'reports'
                    ? await reportDesk({ status: ask.payload.status }, { organizationId, userId })
                    : await myReports({}, { organizationId, userId });
            return { ask, raw };
        } catch (err) {
            log.warn('a live-work read failed', { organizationId, userId, kind: ask.kind, err });
            return { ask, raw: null };
        }
    }));
    return liveWorkFacts(answers);
}
