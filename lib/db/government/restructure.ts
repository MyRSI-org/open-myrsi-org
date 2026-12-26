// Founding and restructuring a government from a template.
//
// TWO CALLS, ONE TRUTH. The preview (subset `gov_restructure_preview`, gov:admin) reads what the restructure would do, by
// name: every live office that would be abolished with each holder whose seat would end, the votes under way that refuse
// it (busy), the elections it would cancel, the bills in passage and the orders in force from abolished offices (they
// stay in force, listed so gov:admin may revoke them), each with its link. It hands back a `baseVersion`: the live office
// and seat ids it read. The plan is built HERE from GOVERNMENT_TEMPLATES (lib/governmentTemplates.ts); a client never
// sends one.
//
// Founding is a restructure of nothing: an org with no government yet takes the template's name, description and section
// set; a restructure keeps the government's own name and description, and changes the sections only when asked
// (`adoptTabs`, off by default).
//
// AFTER the function: the elections it cancelled have their owed work closed (every open action row about them, the vote
// rows included, `system:cancelled`), and one `government_update { kind: 'structure' }` goes out. Every refusal is a 409 in
// words; nothing here says 500 for a refusal.

import { supabase, handleSupabaseError } from '../common.js';
import { RenderableDenial } from '../../errors.js';
import { readExactly, chunksOf } from '../exactReads.js';
import {
    governmentTemplateOf, buildRestructurePlan, formatRestructureBase, parseRestructureBase,
    type GovernmentTemplate, type RestructureBase,
} from '../../governmentTemplates.js';
import { electionLink, billLink, motionLink, orderLink, officeLink } from '../../governmentLinks.js';
import { broadcastGovernmentUpdate, liveSeatFilter, throwIfSeatRule, log, fanOutEveryone, fanOutSeatChanges, type GovActor, type SeatChange } from './internal.js';
import { releaseBenchSeatsOf } from './justice/bench.js';
import { actorIdOf } from './seatAuthority.js';
import { closeElectionWork } from './elections.js';

/** 022's own bounds on the base: at most this many live offices and seats. */
const OFFICE_CAP = 5000;
const SEAT_CAP = 5000;
const ITEM_CAP = 1000;
/** The bills a preview names: on the floor (Voting refuses the restructure; the rest carry on). Never a Draft. */
const BILLS_IN_PASSAGE: readonly string[] = ['Proposed', 'Debate', 'Voting'];

/** The six section keys (022's tabs CHECK); adopting "all six" writes them explicitly. */
const ALL_TABS = ['overview', 'elections', 'legislation', 'motions', 'orders', 'constitution'] as const;

export interface PreviewHolder { holderId: number; userId: number; name: string }
export interface PreviewOffice { id: number; name: string; branchName: string | null; link: string; holders: PreviewHolder[] }
export interface PreviewItem { kind: 'election' | 'bill' | 'motion'; id: number; title: string; status: string; link: string }
export interface PreviewOrder { id: string; title: string; officeName: string | null; link: string }

export interface RestructurePreview {
    template: {
        id: string;
        label: string;
        decides: string;
        branches: Array<{ name: string; branchType: string; offices: Array<{ name: string; fillMethod: string; maxHolders: number }> }>;
    };
    /** No government yet: the template's name, description and sections are taken. */
    founding: boolean;
    baseVersion: string;
    /** The sections now (null = all six) and the template's (null = all six). */
    tabs: { current: string[] | null; template: string[] | null };
    /** Every live office that would be abolished, each holder named. */
    offices: PreviewOffice[];
    seatsEnding: number;
    /** Votes under way: the restructure is refused until each is concluded, cancelled or certified. */
    busy: PreviewItem[];
    /** Elections on the abolished offices that would be cancelled. */
    cancels: PreviewItem[];
    /** The viewer stands in one of `cancels`: the restructure is refused for them. */
    standsInCancelled: boolean;
    /** Bills in passage (proposed, in debate): they carry on. A Draft is never listed. */
    inFlight: PreviewItem[];
    /** Orders in force issued from an office that would be abolished: they stay in force. */
    ordersInForce: PreviewOrder[];
}

export interface RestructureResult {
    cancelledElections: number[];
    endedSeats: number;
    lapsedSeats: number;
    archivedOffices: number;
    branches: number[];
    offices: number[];
}

// ── Refusals ───────────────────────────────────────────────────────────────────────────────────────

const REFUSALS = Object.freeze({
    unknown_template: { code: 'UNKNOWN_TEMPLATE', status: 400, words: 'Choose one of the templates.' },
    stale_preview: { code: 'STALE_PREVIEW', status: 409, words: 'The government changed since you previewed it. Preview it again.' },
    restructure_busy: { code: 'RESTRUCTURE_BUSY', status: 409, words: 'A vote is under way. Conclude, cancel or certify it first: the preview lists each one.' },
    restructure_candidate: { code: 'RESTRUCTURE_CANDIDATE', status: 409, words: 'You stand in an election this would cancel. Withdraw from it first, or ask another administrator.' },
    not_a_member: { code: 'NOT_A_MEMBER', status: 403, words: 'You are not a member of this organization.' },
    bad_plan: { code: 'RESTRUCTURE_REFUSED', status: 409, words: 'That restructure could not be built. Preview it again.' },
    branch_in_use: { code: 'STALE_PREVIEW', status: 409, words: 'The government changed while it was restructured. Preview it again.' },
} as const);
type RefusalKey = keyof typeof REFUSALS;

export function restructureRefusal(key: RefusalKey, organizationId: string, fields: Record<string, unknown> = {}): RenderableDenial {
    const r = REFUSALS[key];
    return new RenderableDenial(r.words, {
        auditEvent: 'government.restructure.refused', outcome: 'refused', clientCode: r.code, httpStatus: r.status,
        fields: { organizationId, reason: key, ...fields },
    });
}

/** The P0001 refusals of gov_restructure, by message. */
const RPC_REFUSALS: ReadonlySet<string> = new Set(['bad_plan', 'stale_preview', 'restructure_busy', 'restructure_candidate', 'not_a_member', 'branch_in_use']);

// ── The preview ────────────────────────────────────────────────────────────────────────────────────

function templateOrRefuse(organizationId: string, templateId: unknown): GovernmentTemplate {
    const t = governmentTemplateOf(templateId);
    if (!t) throw restructureRefusal('unknown_template', organizationId);
    return t;
}

async function readConfig(organizationId: string): Promise<{ tabs: string[] | null } | null> {
    const { data, error } = await supabase.from('government_configs').select('id, tabs').eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Could not read the government.' });
    if (!data) return null;
    const tabs = (data as { tabs?: unknown }).tabs;
    return { tabs: Array.isArray(tabs) ? tabs.filter((t): t is string => typeof t === 'string') : null };
}

type OfficeRow = { id: number; name: string; branch_id: number | null };
type SeatRow = { id: number; position_id: number; user_id: number };

/** The live offices and their live seats, exactly as 022 reads them (not abolished; open and inside the term). */
async function readBase(organizationId: string, nowIso: string): Promise<{ offices: OfficeRow[]; seats: SeatRow[] }> {
    const offices = await readExactly<OfficeRow>("the government's offices", OFFICE_CAP,
        () => supabase.from('government_positions').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).is('archived_at', null),
        (from, to) => supabase.from('government_positions').select('id, name, branch_id')
            .eq('organization_id', organizationId).is('archived_at', null)
            .order('id', { ascending: true }).range(from, to));
    const seats: SeatRow[] = [];
    for (const ids of chunksOf(offices.map((o) => o.id))) {
        seats.push(...await readExactly<SeatRow>("the offices' seats", SEAT_CAP,
            () => liveSeatFilter(supabase.from('government_position_holders').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).in('position_id', ids), nowIso),
            (from, to) => liveSeatFilter(supabase.from('government_position_holders').select('id, position_id, user_id')
                .eq('organization_id', organizationId).in('position_id', ids)
                .order('id', { ascending: true }).range(from, to), nowIso)));
    }
    if (seats.length > SEAT_CAP) throw new Error('Could not read the seats: there are too many to restructure at once.');
    return { offices, seats: seats.sort((a, b) => a.id - b.id) };
}

type Titled = { id: number; title: string | null; status: string; position_id?: number | null };

/** The elections, bills or motions in these statuses, exact (a refusal past ITEM_CAP, never a part). */
function readTitled(table: 'government_elections' | 'government_legislation' | 'government_motions', what: string, organizationId: string, statuses: readonly string[]): Promise<Titled[]> {
    const cols = table === 'government_elections' ? 'id, title, status, position_id' : 'id, title, status';
    const from = () => supabase.from(table as 'government_elections');
    return readExactly<Titled>(what, ITEM_CAP,
        () => from().select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).in('status', [...statuses]),
        (lo, hi) => from().select(cols).eq('organization_id', organizationId).in('status', [...statuses])
            .order('id', { ascending: true }).range(lo, hi));
}

/**
 * What a restructure to `templateId` would do, read now, by name (gov:admin). A read that fails throws: a preview that
 * missed a holder or a vote under way would misstate a destructive act.
 */
export async function previewRestructure(organizationId: string, actor: GovActor | undefined, templateId: unknown): Promise<RestructurePreview> {
    if (!organizationId) throw new Error('previewRestructure: organizationId is required');
    const viewerId = actorIdOf(actor, organizationId);
    const template = templateOrRefuse(organizationId, templateId);
    const nowIso = new Date().toISOString();

    const config = await readConfig(organizationId);
    const { offices, seats } = await readBase(organizationId, nowIso);
    const officeIds = new Set(offices.map((o) => o.id));

    // Branch names for the offices (live or not: an office's own branch, by id, in this org).
    const branchIds = [...new Set(offices.map((o) => o.branch_id).filter((b): b is number => typeof b === 'number'))];
    const branchName = new Map<number, string>();
    for (const ids of chunksOf(branchIds)) {
        const { data, error } = await supabase.from('government_branches').select('id, name')
            .eq('organization_id', organizationId).in('id', ids).order('id', { ascending: true }).limit(ids.length);
        handleSupabaseError({ error, message: 'Could not read the branches.' });
        for (const b of (data ?? []) as Array<{ id: number; name: string }>) branchName.set(b.id, b.name);
    }

    // Every holder by name (gov:admin reads the holders already; a departed member reads as one).
    const holderIds = [...new Set(seats.map((s) => s.user_id))].sort((a, b) => a - b);
    const nameOf = new Map<number, string>();
    for (const ids of chunksOf(holderIds)) {
        const { data, error } = await supabase.from('users').select('id, name')
            .eq('organization_id', organizationId).in('id', ids).order('id', { ascending: true }).limit(ids.length);
        handleSupabaseError({ error, message: 'Could not read the holders.' });
        for (const u of (data ?? []) as Array<{ id: number; name: string | null }>) nameOf.set(u.id, u.name ?? '');
    }

    const busy: PreviewItem[] = [];
    const cancels: PreviewItem[] = [];
    const elections = await readTitled('government_elections', 'the elections under way', organizationId,
        ['Draft', 'Candidacy', 'Voting', 'Counting', 'Counted']);
    for (const e of elections) {
        const item: PreviewItem = { kind: 'election', id: e.id, title: e.title ?? '', status: e.status, link: electionLink(e.id) };
        if (e.status === 'Voting' || e.status === 'Counting' || e.status === 'Counted') busy.push(item);
        else if (typeof e.position_id === 'number' && officeIds.has(e.position_id)) cancels.push(item);
    }
    // A Draft is not in passage, and it is its author's alone on every path: it carries on through a restructure
    // untouched, so the preview never names one (another member's title would reach gov:admin here).
    const bills = await readTitled('government_legislation', 'the bills in passage', organizationId, BILLS_IN_PASSAGE);
    const inFlight: PreviewItem[] = [];
    for (const b of bills) {
        const item: PreviewItem = { kind: 'bill', id: b.id, title: b.title ?? '', status: b.status, link: billLink(b.id) };
        (b.status === 'Voting' ? busy : inFlight).push(item);
    }
    const motions = await readTitled('government_motions', 'the motions on the floor', organizationId, ['Open', 'Voting']);
    for (const m of motions) busy.push({ kind: 'motion', id: m.id, title: m.title ?? '', status: m.status, link: motionLink(m.id) });

    let standsInCancelled = false;
    if (cancels.length > 0) {
        const { count, error } = await supabase.from('government_election_candidates').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('user_id', viewerId).is('withdrawn_at', null).in('election_id', cancels.map((c) => c.id));
        handleSupabaseError({ error, message: 'Could not read the candidates.' });
        standsInCancelled = (count ?? 0) > 0;
    }

    const ordersInForce: PreviewOrder[] = [];
    if (offices.length > 0) {
        for (const ids of chunksOf(offices.map((o) => o.id))) {
            const rows = await readExactly<{ id: string; title: string | null; issuer_position_id: number | null }>('the orders in force', ITEM_CAP,
                () => supabase.from('government_orders').select('id', { count: 'exact', head: true })
                    .eq('organization_id', organizationId).eq('status', 'active').in('issuer_position_id', ids)
                    .or(`expires_at.is.null,expires_at.gt."${nowIso}"`),
                (from, to) => supabase.from('government_orders').select('id, title, issuer_position_id')
                    .eq('organization_id', organizationId).eq('status', 'active').in('issuer_position_id', ids)
                    .or(`expires_at.is.null,expires_at.gt."${nowIso}"`)
                    .order('id', { ascending: true }).range(from, to));
            const officeName = new Map(offices.map((o) => [o.id, o.name]));
            for (const o of rows) {
                ordersInForce.push({ id: o.id, title: o.title ?? '', officeName: o.issuer_position_id != null ? officeName.get(o.issuer_position_id) ?? null : null, link: orderLink(o.id) });
            }
        }
    }

    return {
        template: {
            id: template.id,
            label: template.label,
            decides: template.decides,
            branches: template.branches.map((b) => ({
                name: b.name, branchType: b.branchType,
                offices: b.offices.map((o) => ({ name: o.name, fillMethod: o.fillMethod, maxHolders: o.maxHolders })),
            })),
        },
        founding: config === null,
        baseVersion: formatRestructureBase({ offices: offices.map((o) => o.id), seats: seats.map((s) => s.id) }),
        tabs: { current: config?.tabs ?? null, template: template.tabs ? [...template.tabs] : null },
        offices: offices.map((o) => ({
            id: o.id,
            name: o.name,
            branchName: o.branch_id != null ? branchName.get(o.branch_id) ?? null : null,
            link: officeLink(o.id),
            holders: seats.filter((s) => s.position_id === o.id).map((s) => ({ holderId: s.id, userId: s.user_id, name: nameOf.get(s.user_id) ?? '' })),
        })),
        seatsEnding: seats.length,
        busy,
        cancels,
        standsInCancelled,
        inFlight,
        ordersInForce,
    };
}

// ── The restructure ────────────────────────────────────────────────────────────────────────────────

export interface RestructureInput {
    templateId: unknown;
    baseVersion: unknown;
    /** Take the template's sections (a restructure only; founding always takes them). */
    adoptTabs?: unknown;
}

/**
 * Replace the government's structure with a template's (gov:admin), all or nothing, through `gov_restructure`. The base is
 * the preview's; a government that moved since is refused (409 STALE_PREVIEW). Returns what the function did.
 */
export async function restructureGovernment(organizationId: string, actor: GovActor | undefined, input: RestructureInput): Promise<RestructureResult> {
    if (!organizationId) throw new Error('restructureGovernment: organizationId is required');
    const actorId = actorIdOf(actor, organizationId);
    const template = templateOrRefuse(organizationId, input.templateId);
    const base: RestructureBase | null = parseRestructureBase(input.baseVersion);
    if (!base) throw restructureRefusal('stale_preview', organizationId, { template: template.id });

    const config = await readConfig(organizationId);
    const founding = config === null;
    const plan = buildRestructurePlan(template, { founding });
    // Sections follow the type for a NEW government only; a restructure takes them when asked.
    const adoptTabs: string[] | null = founding
        ? (template.tabs ? [...template.tabs] : null)
        : input.adoptTabs === true ? [...(template.tabs ?? ALL_TABS)] : null;

    // The members whose seats this restructure will end (every open seat in the offices it abolishes: the live ones the
    // base names, and any past its term that 022 records as it goes), read BEFORE the call so their clients re-read their
    // permissions once it has run. A read that fails tells every member's client instead (it never refuses the act).
    const seated = await openSeatsIn(organizationId, base.offices);

    const { data, error } = await supabase.rpc('gov_restructure', {
        p_org: organizationId,
        p_actor: actorId,
        p_base: { offices: base.offices, seats: base.seats },
        p_plan: plan,
        p_adopt_tabs: adoptTabs,
    });
    if (error) {
        if (error.code === 'P0001' && RPC_REFUSALS.has(String(error.message ?? '').trim())) {
            throw restructureRefusal(String(error.message).trim() as RefusalKey, organizationId, { template: template.id });
        }
        throwIfSeatRule(error, organizationId, { template: template.id });
        handleSupabaseError({ error, message: 'Could not restructure the government.' });
    }
    const out = (data ?? {}) as Partial<RestructureResult>;
    const ids = (v: unknown): number[] => (Array.isArray(v) ? v.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0) : []);
    const result: RestructureResult = {
        cancelledElections: ids(out.cancelledElections),
        endedSeats: Number(out.endedSeats) || 0,
        lapsedSeats: Number(out.lapsedSeats) || 0,
        archivedOffices: Number(out.archivedOffices) || 0,
        branches: ids(out.branches),
        offices: ids(out.offices),
    };
    // The cancelled elections' owed work (a flag, a vote row) is closed: an action about a contest that will never run is
    // a badge nobody can clear.
    try {
        await closeElectionWork(organizationId, result.cancelledElections, 'cancelled');
    } catch (err) {
        log.warn('restructure: the cancelled elections\' work was not closed', { organizationId, err });
    }
    // The ended seats' office grants ended with them (never fails the restructure).
    if (seated === null) fanOutEveryone(organizationId);
    else await fanOutSeatChanges(organizationId, seated);
    // A judge whose seat the restructure ended leaves the bench; each case is redrawn. Seats that could not be read check
    // every live bench seat in the org (never fails the restructure).
    await releaseBenchSeatsOf(organizationId, seated === null ? null : seated.map((s) => s.userId));
    broadcastGovernmentUpdate(organizationId, 'structure');
    return result;
}

/** The open seats (ended_at NULL, live or past their term) in these offices, by member and office; null when unread. */
async function openSeatsIn(organizationId: string, officeIds: readonly number[]): Promise<SeatChange[] | null> {
    const out: SeatChange[] = [];
    try {
        for (const ids of chunksOf([...new Set(officeIds)].sort((a, b) => a - b))) {
            const rows = await readExactly<{ id: number; user_id: number; position_id: number }>('the offices\' open seats', SEAT_CAP,
                () => supabase.from('government_position_holders').select('id', { count: 'exact', head: true })
                    .eq('organization_id', organizationId).in('position_id', ids).is('ended_at', null),
                (from, to) => supabase.from('government_position_holders').select('id, user_id, position_id')
                    .eq('organization_id', organizationId).in('position_id', ids).is('ended_at', null)
                    .order('id', { ascending: true }).range(from, to));
            for (const r of rows) out.push({ userId: r.user_id, positionId: r.position_id });
        }
    } catch (err) {
        log.warn('restructure: the open seats could not be read before the call; every member re-reads after it', { organizationId, err });
        return null;
    }
    return out;
}
