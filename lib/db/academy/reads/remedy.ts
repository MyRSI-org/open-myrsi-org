// People Ops' `people_openings` gains, per certificate gap in the viewer's own measure against each opening, the
// published course that awards it and its next open intake. Only while the Academy is on and the viewer holds
// academy:view (the dispatcher decides both); its own band, so a remedy that could not be read never costs the
// openings their answer.
import type { JobPosting } from '../../../../types.js';
import type { AcademyBlock, AcademyRemedy } from '../../../academyReads.js';
import { block, readRemedies, requireOrg } from './common.js';

/** Each certificate gap on these openings' measures, by certificate id, with what would close it (none: absent). */
export async function readOpeningRemedies(organizationId: string, openings: readonly JobPosting[]): Promise<AcademyBlock<Record<string, AcademyRemedy>>> {
    requireOrg('readOpeningRemedies', organizationId);
    return block(organizationId, 'the openings\' remedies', async () => {
        const certs = openings.flatMap((o) => (o.viewerMatch?.gaps ?? []).flatMap((g) => (g.kind === 'certification' ? [g.certificationId] : [])));
        const found = await readRemedies(organizationId, certs);
        const out: Record<string, AcademyRemedy> = {};
        for (const [id, remedy] of found) out[String(id)] = remedy;
        return out;
    });
}
