// `people_openings`: the org's open vacancies, decided by the reader's audience, which the handler decides (never the
// request): a member holding hr:view reads every advertised opening, internal and external, nominations included, each
// with the bar it inherits from its position (an unreadable bar says so, never an empty bar); a Client reads the
// external ones taking applications, through an allowlist; anyone else reads nothing. A legacy vacancy naming no
// position is a member's to read (v15's Gazette listed it and hr:apply takes it), never a Client's or the door's. The
// audience's filter runs in SQL and again on the rows (belt and braces, like the door's pickPublicOpenings); a row the
// second check drops takes the meta with it. Strict.

import { supabase } from '../common.js';
import { listMetaOf } from '../../listMeta.js';
import { toJobPosting } from '../mappers.js';
import { withInheritedRequirements, withViewerMatch } from '../vacancies.js';
import type { JobPosting, ListMeta } from '../../../types.js';
import { requireOrg, rowsOf } from './common.js';

export type OpeningsAudience = 'member' | 'client' | 'none';

export const OPENINGS_MAX = 100;
/** What each audience reads by a position's advertising; hr:apply takes an opening only on the same rule (lib/db/hrRecruitment.ts). */
export const MEMBER_ADVERTISE = ['internal', 'external', 'both'] as const;
export const CLIENT_ADVERTISE = ['external', 'both'] as const;

const MEMBER_COLS = 'id, title, department, description, requirements, status, created_at, updated_at, position_id, mode, '
    + 'seats, closes_at, commitment, reader_label';
const MEMBER_SELECT = `${MEMBER_COLS}, position:personnel_positions!inner(id, name, description, icon, department, advertise)`;
const CLIENT_SELECT = 'id, title, department, description, closes_at, commitment, reader_label, mode, '
    + 'position:personnel_positions!inner(advertise)';

/** What a Client reads of an opening: the role and how to take it up, never its bar, seats or internal brief. */
export interface ClientOpening {
    id: string;
    title: string;
    department: string;
    description: string;
    closesAt: string | null;
    commitment: string | null;
    readerLabel: string | null;
}

export type PeopleOpenings =
    | { audience: 'member'; rows: JobPosting[]; meta: ListMeta | null }
    | { audience: 'client'; rows: ClientOpening[]; meta: ListMeta | null }
    | { audience: 'none'; rows: []; meta: null };

type Raw = Record<string, unknown> & { position?: { advertise?: unknown } | null };

/** The page's order (created_at, then id, both descending), for the member's two reads merged. */
function newestFirst(a: Raw, b: Raw): number {
    const ca = String(a.created_at ?? '');
    const cb = String(b.created_at ?? '');
    if (ca !== cb) return ca < cb ? 1 : -1;
    const ia = String(a.id ?? '');
    const ib = String(b.id ?? '');
    return ia === ib ? 0 : ia < ib ? 1 : -1;
}

export async function readPeopleOpenings(organizationId: string, audience: OpeningsAudience, nowMs: number = Date.now(), viewerId?: number): Promise<PeopleOpenings> {
    requireOrg('readPeopleOpenings', organizationId);
    if (audience === 'none') return { audience: 'none', rows: [], meta: null };
    const allowed: readonly string[] = audience === 'member' ? MEMBER_ADVERTISE : CLIENT_ADVERTISE;
    const nowIso = new Date(nowMs).toISOString();
    let q = supabase.from('hr_job_postings')
        .select(audience === 'member' ? MEMBER_SELECT : CLIENT_SELECT)
        .eq('organization_id', organizationId)
        .eq('status', 'Open')
        .in('position.advertise', [...allowed])
        .or(`closes_at.is.null,closes_at.gt."${nowIso}"`);
    // A Client applies to an opening; a nomination is the org's to make: never theirs to read.
    if (audience === 'client') q = q.eq('mode', 'open');
    let raw = rowsOf<Raw>(await q.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(OPENINGS_MAX), 'the openings');
    if (audience === 'member') {
        // The legacy vacancies naming no position, read on their own (the inner embed above cannot return them), then
        // merged newest first under the same cap: a cut either read makes is a saturated page, never a complete one.
        const legacy = rowsOf<Raw>(await supabase.from('hr_job_postings')
            .select(MEMBER_COLS)
            .eq('organization_id', organizationId)
            .eq('status', 'Open')
            .is('position_id', null)
            .or(`closes_at.is.null,closes_at.gt."${nowIso}"`)
            .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(OPENINGS_MAX), 'the openings');
        raw = [...raw, ...legacy].sort(newestFirst).slice(0, OPENINGS_MAX);
    }
    // The second check: the audience's advertising (a member's legacy row names no position), the open mode for a
    // Client, and not closed.
    const legacyRow = (r: Raw) => audience === 'member' && r.position_id === null && r.position == null;
    const kept = raw.filter((r) => (legacyRow(r) || allowed.includes(String(r.position?.advertise)))
        && (audience === 'member' || r.mode === 'open')
        && (typeof r.closes_at !== 'string' || Date.parse(r.closes_at) > nowMs));
    const meta = kept.length === raw.length ? listMetaOf(kept, OPENINGS_MAX) : null;
    if (audience === 'client') {
        const rows: ClientOpening[] = kept.map((r) => ({
            id: String(r.id),
            title: typeof r.title === 'string' ? r.title : '',
            department: typeof r.department === 'string' ? r.department : '',
            description: typeof r.description === 'string' ? r.description : '',
            closesAt: typeof r.closes_at === 'string' ? r.closes_at : null,
            commitment: typeof r.commitment === 'string' ? r.commitment : null,
            readerLabel: typeof r.reader_label === 'string' ? r.reader_label : null,
        }));
        return { audience: 'client', rows, meta };
    }
    const postings = kept.map((r) => {
        const { position, ...rest } = r;
        const p = position as Record<string, unknown> | null | undefined;
        // The position rides without its advertising word (the filter's, not the screen's).
        const clean = p ? { id: p.id, name: p.name, description: p.description, icon: p.icon, department: p.department } : null;
        return toJobPosting({ ...rest, position: clean } as unknown as Parameters<typeof toJobPosting>[0]);
    });
    // A member reads each bar with themselves measured against it, when the handler names the viewer.
    const withBars = await withInheritedRequirements(organizationId, postings);
    const rows = typeof viewerId === 'number' ? await withViewerMatch(organizationId, viewerId, withBars, nowMs) : withBars;
    return { audience: 'member', rows, meta };
}
