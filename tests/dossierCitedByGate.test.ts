import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The dossier's Cited by behind the subject's own gate (lib/db/intel/reads/subject.ts readSubjectFile): the Wiki is asked
// only once the subject opens for this reader, as the acting member the handler passes; a subject they cannot open
// (missing, another org's, every record above them) is the ONE 404 with nothing new read, and its answer is unchanged. What
// the Wiki read returns is dossierCitedBy's.
// =============================================================================

const h = vi.hoisted(() => ({
    fake: null as null | { from: (t: string) => unknown; rpc: (fn: string, a: Record<string, unknown>) => unknown },
    citedBy: vi.fn(),
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: {
            from: (t: string) => (h.fake as NonNullable<typeof h.fake>).from(t),
            rpc: (fn: string, a: Record<string, unknown>) => (h.fake as NonNullable<typeof h.fake>).rpc(fn, a),
        },
    };
});
vi.mock('../lib/db/wikiCitedBy', () => ({ readWikiCitedBy: h.citedBy, WIKI_CITED_BY_MAX: 10 }));

import { readSubjectFile } from '../lib/db/intel/reads/subject';
import { intelReaderOf } from '../lib/intelReader';
import { makeIntelReadsFake, subject, record, standing, user, ORG, OTHER_ORG, NOW } from './fixtures/intelReadsFake';

const OPEN = '5ab1ec70-0000-4000-8000-000000000b01';
const ABOVE = '5ab1ec70-0000-4000-8000-000000000b02';
const FOREIGN = '5ab1ec70-0000-4000-8000-000000000b03';
const MISSING = '5ab1ec70-0000-4000-8000-000000000bff';
const CITED = { pages: [{ kind: 'page', id: 'e1000000-0000-4000-8000-000000000001', title: 'The Yela lane', template: 'plain', updatedAt: NOW }], meta: { cap: 10, returned: 1, saturated: false, oldestIncludedAt: NOW } };
const ACTING = { id: 5, organizationId: ORG, roleId: 902, permissions: ['intel:view', 'wiki:view'], clearanceLevel: { level: 1 }, limitingMarkers: [] };

beforeEach(() => {
    const f = makeIntelReadsFake({
        intel_subjects: [subject({ id: OPEN, handle: 'OpenFile' }), subject({ id: ABOVE, handle: 'SecretHandle' }), subject({ id: FOREIGN, handle: 'TheirFile', organization_id: OTHER_ORG })],
        intel_reports: [
            record(OPEN, { summary: 'open', created_by_id: 99 }),
            record(ABOVE, { summary: 'SECRET', classification_level: 5, created_by_id: 99 }),
            record(FOREIGN, { summary: 'theirs', organization_id: OTHER_ORG, created_by_id: 99 }),
        ],
        intel_report_limiting_markers: [], warrants: [], warrant_limiting_markers: [], warrant_notes: [],
        intel_standings: [standing(OPEN), standing(ABOVE)], intel_source_tiers: [], trusted_intel_feeds: [],
        users: [user(99), user(5)],
        intel_bulletins: [], intel_bulletin_limiting_markers: [], intel_collection_tasks: [], intel_task_takers: [], intel_watch: [],
        intel_standing_changes: [], intel_ai_reads: [], intel_report_questions: [], security_limiting_markers: [], platform_locations: [],
    });
    h.fake = f.client;
    h.citedBy.mockReset();
    h.citedBy.mockResolvedValue(CITED);
});

const member = intelReaderOf({ id: 5, permissions: ['intel:view'], clearanceLevel: { level: 1 } });

describe('the subject\'s gate first', () => {
    it('a subject the reader opens carries Cited by, asked of the Wiki as the acting member', async () => {
        const file = await readSubjectFile(ORG, member, OPEN, NOW, ACTING);
        expect(file?.subject.handle).toBe('OpenFile');
        expect(file?.citedBy).toEqual(CITED);
        expect(h.citedBy).toHaveBeenCalledTimes(1);
        expect(h.citedBy).toHaveBeenCalledWith(ORG, ACTING, OPEN);
    });

    it.each([['missing', MISSING], ['another org\'s', FOREIGN], ['every record above the reader', ABOVE]])('%s: the ONE 404, and the Wiki is never asked', async (_why, id) => {
        expect(await readSubjectFile(ORG, member, id, NOW, ACTING)).toBeNull();
        expect(h.citedBy).not.toHaveBeenCalled();
    });

    it('no acting member handed in: the Wiki read is asked with none (it answers null)', async () => {
        await readSubjectFile(ORG, member, OPEN, NOW);
        expect(h.citedBy).toHaveBeenCalledWith(ORG, null, OPEN);
    });
});
