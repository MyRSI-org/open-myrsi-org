import { supabase, handleSupabaseError } from './common.js';
import {
    validateTemplatePayload, sanitizeCommsPlan, COMMS_PLAN_MAX, TEMPLATE_ROE_MAX, ELEMENT_LABEL_MAX,
} from '../operation-template-validate.js';
import { stripHtmlSingleLine } from '../textSanitize.js';
import { assertWroteRow, auditId, recordGoneDenial } from './recordGone.js';
import { textForOutsiders } from '../wiki/textTokens.js';
import { OPERATION_TEXT_LIMITS } from '../operations/phase.js';
import { seatRoleToStore } from '../operations/splitBasis.js';
import { seatCertificateIdsOf } from '../operations/seatCertificate.js';
import { assertSeatCertificatesInOrg } from './opSeats.js';
import type { Tables } from './rows.js';
import { listMetaOf } from '../listMeta.js';
import type {
    ListMeta,
    OperationTemplate,
    OperationTemplatePayload,
    OperationTemplatePhase,
    OperationTemplateMilestone,
    OperationTemplateTask,
    TaskPriority,
} from '../../types.js';

// operation_templates row plus the joined creator name embed.
type TemplateRow = Tables<'operation_templates'> & { creator?: { name?: string | null } | null };

// Re-export so existing call sites in lib/db.ts (`export * from './db/operation-templates.js'`)
// continue to expose validateTemplatePayload to the rest of the server.
export { validateTemplatePayload };

// ---------------------------------------------------------------------------
// Row mapper
// ---------------------------------------------------------------------------

// Accepts `unknown` because the `: string`-typed TEMPLATE_SELECT defeats
// supabase-js row inference (it returns GenericStringError); the real row shape
// is asserted here, matching the as-unknown-as pattern used for the other
// embed-bearing selects (e.g. SERVICE_REQUEST_SELECT in lib/db.ts).
function toTemplate(row: unknown): OperationTemplate | null {
    if (!row) return null;
    const r = row as TemplateRow;
    return {
        id: r.id,
        organizationId: r.organization_id,
        name: r.name,
        description: r.description || undefined,
        createdBy: r.created_by ?? undefined,
        createdByName: r.creator?.name || undefined,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        payload: r.payload as unknown as OperationTemplatePayload,
    };
}

// Explicit columns (the toTemplate mapper's full field set) — no wildcard. Typed
// `: string` (like SERVICE_REQUEST_SELECT in lib/db.ts) so supabase-js doesn't over-infer
// the embed as a to-many array; the mapper casts the row shape.
const TEMPLATE_SELECT: string = 'id, organization_id, name, description, created_by, created_at, updated_at, payload, creator:users!operation_templates_created_by_fkey(name)';

/**
 * Every certificate a payload's elements name is this org's, before it is stored or instantiated: a template's and the
 * wizard's inline tree alike are client-supplied keys into a structure table (SecurityDenial, one audit line, no write).
 */
export async function assertPayloadCertificatesInOrg(organizationId: string, payload: unknown): Promise<void> {
    const elements = (payload as { elements?: unknown } | null | undefined)?.elements;
    await assertSeatCertificatesInOrg(organizationId, seatCertificateIdsOf(elements));
}

// ---------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------

/**
 * The most templates one list read returns: the payloads ride on the list (the wizard and the page read them), so the read is
 * bounded, and its `ListMeta` (`listMetaOf`, the org filter is all of it, in SQL) says when it reached the bound, so "N
 * templates" is never a count of a cut list. 100 at about 1.4 KB a payload is some 140 KB; production holds 11.
 */
export const OPERATION_TEMPLATES_CAP = 100;

/** The org's templates by name, at most OPERATION_TEMPLATES_CAP, and whether that was all of them. */
export interface OperationTemplatesWindow {
    templates: OperationTemplate[];
    meta: ListMeta;
}

export async function listOperationTemplates(organizationId: string): Promise<OperationTemplatesWindow> {
    if (!organizationId) throw new Error('listOperationTemplates: organizationId is required');
    // Strict: a read that fails throws, and the operations subset still loads without it (lib/db.ts getOperationsState omits
    // the key). Only a table not migrated yet has none.
    const { data, error } = await supabase
        .from('operation_templates')
        .select(TEMPLATE_SELECT)
        .eq('organization_id', organizationId)
        .order('name', { ascending: true })
        .order('id', { ascending: true })
        .limit(OPERATION_TEMPLATES_CAP);
    if (error && error.code === '42P01') return { templates: [], meta: listMetaOf([], OPERATION_TEMPLATES_CAP) };
    handleSupabaseError({ error, message: 'Failed to list operation templates' });
    const rows = (data ?? []) as unknown as TemplateRow[];
    return {
        templates: rows.map(toTemplate).filter(Boolean) as OperationTemplate[],
        // On the rows the window read, so a full window says so whatever the mapper keeps.
        meta: listMetaOf(rows, OPERATION_TEMPLATES_CAP),
    };
}

export async function getOperationTemplate(organizationId: string, id: number): Promise<OperationTemplate | null> {
    const { data, error } = await supabase
        .from('operation_templates')
        .select(TEMPLATE_SELECT)
        .eq('organization_id', organizationId)
        .eq('id', id)
        .single();
    if (error?.code === 'PGRST116') return null;
    handleSupabaseError({ error, message: 'Failed to fetch operation template' });
    return toTemplate(data);
}

export async function createOperationTemplate(
    organizationId: string,
    userId: number,
    name: string,
    description: string | null,
    payload: OperationTemplatePayload,
): Promise<OperationTemplate> {
    const trimmed = name?.trim();
    if (!trimmed) throw new Error('Template name is required.');
    const validated = validateTemplatePayload(payload);
    await assertPayloadCertificatesInOrg(organizationId, validated);

    const { data, error } = await supabase
        .from('operation_templates')
        .insert({
            organization_id: organizationId,
            name: trimmed,
            description: description?.trim() || null,
            created_by: userId,
            payload: validated,
        })
        .select(TEMPLATE_SELECT)
        .single();
    if (error?.code === '23505') {
        const err: Error & { code?: string } = new Error(`A template named "${trimmed}" already exists.`);
        err.code = 'TEMPLATE_NAME_TAKEN';
        throw err;
    }
    handleSupabaseError({ error, message: 'Failed to create operation template' });
    return toTemplate(data) as OperationTemplate;
}

export async function updateOperationTemplate(
    organizationId: string,
    id: number,
    updates: { name?: string; description?: string | null; payload?: OperationTemplatePayload },
): Promise<{ template: OperationTemplate; written: boolean }> {
    const patch: { name?: string; description?: string | null; payload?: OperationTemplatePayload } = {};
    if (updates.name !== undefined) {
        const trimmed = updates.name.trim();
        if (!trimmed) throw new Error('Template name cannot be empty.');
        patch.name = trimmed;
    }
    if (updates.description !== undefined) patch.description = updates.description?.trim() || null;
    if (updates.payload !== undefined) {
        patch.payload = validateTemplatePayload(updates.payload);
        await assertPayloadCertificatesInOrg(organizationId, patch.payload);
    }

    // An empty change writes nothing (PostgREST answers no row for it): the template is read, org-scoped, and answered as it is,
    // `written: false`, so the handler signals nothing. Another org's id and a missing one are the one 404 either way, thrown
    // before the handler signals.
    if (Object.keys(patch).length === 0) {
        const { data: rows, error: readError } = await supabase
            .from('operation_templates')
            .select(TEMPLATE_SELECT)
            .eq('organization_id', organizationId)
            .eq('id', id)
            .limit(1);
        handleSupabaseError({ error: readError, message: 'Failed to read operation template' });
        const row = ((rows ?? []) as unknown[])[0];
        if (!row) throw recordGoneDenial(organizationId, { templateId: auditId(id) });
        return { template: toTemplate(row) as OperationTemplate, written: false };
    }

    const { data, error } = await supabase
        .from('operation_templates')
        .update(patch)
        .eq('organization_id', organizationId)
        .eq('id', id)
        .select(TEMPLATE_SELECT)
        .maybeSingle();
    if (error?.code === '23505') {
        const err: Error & { code?: string } = new Error(`A template with that name already exists.`);
        err.code = 'TEMPLATE_NAME_TAKEN';
        throw err;
    }
    handleSupabaseError({ error, message: 'Failed to update operation template' });
    if (!data) throw recordGoneDenial(organizationId, { templateId: auditId(id) });
    return { template: toTemplate(data) as OperationTemplate, written: true };
}

export async function deleteOperationTemplate(organizationId: string, id: number): Promise<void> {
    const { data: gone, error } = await supabase
        .from('operation_templates')
        .delete()
        .eq('organization_id', organizationId)
        .eq('id', id)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to delete operation template' });
    assertWroteRow(gone, organizationId, { templateId: auditId(id) });
}

// ---------------------------------------------------------------------------
// Extract from existing operation
// ---------------------------------------------------------------------------
// Reads an existing operation's phases, tasks, and schedule entries and shapes
// them into a template payload. Unphased tasks/milestones are bundled under a
// synthetic phase named "General" so the template stays a flat list of phases.
// Milestone offsets are computed relative to the operation's scheduled_start,
// if it has one — otherwise milestones are stored without offsetMinutes.

export async function extractTemplatePayloadFromOperation(
    organizationId: string,
    operationId: string,
): Promise<OperationTemplatePayload> {
    const [opRes, phasesRes, tasksRes, entriesRes] = await Promise.all([
        supabase.from('operations').select('id, scheduled_start, roe, comms_plan').eq('id', operationId).eq('organization_id', organizationId).single(),
        supabase.from('operation_phases').select('id, name, description, phase_type, color, sort_order').eq('operation_id', operationId).order('sort_order'),
        supabase.from('operation_tasks').select('id, title, description, task_type, priority, phase_id, sort_order').eq('operation_id', operationId).order('sort_order'),
        supabase.from('operation_schedule_entries').select('id, label, notes, scheduled_time, phase_id, sort_order').eq('operation_id', operationId).order('sort_order'),
    ]);
    handleSupabaseError({ error: opRes.error, message: 'Failed to load operation for template extraction' });
    handleSupabaseError({ error: phasesRes.error, message: 'Failed to load phases for template extraction' });
    handleSupabaseError({ error: tasksRes.error, message: 'Failed to load tasks for template extraction' });
    handleSupabaseError({ error: entriesRes.error, message: 'Failed to load milestones for template extraction' });

    // The elements and their seats come along — read only once the operation is known to be this
    // org's (the read above), capped at operation:create's own 30 × 30.
    const { data: slotRows, error: slotErr } = await supabase.from('operation_ship_slots')
        .select('id, parent_slot_id, label, seat_role, ship_id, sort_order, required_certification_id')
        .eq('operation_id', operationId)
        .order('sort_order', { ascending: true })
        .order('id', { ascending: true })
        .limit(1000);
    handleSupabaseError({ error: slotErr, message: 'Failed to load elements for template extraction' });
    type SlotRow = { id: number; parent_slot_id: number | null; label: string; seat_role: string | null; ship_id: number | null; required_certification_id?: number | null };
    const slotList = (slotRows ?? []) as SlotRow[];
    // An older element's name can run past the template's cap: it is cut to fit, like the ROE, rather than
    // failing the whole template; a name with nothing left is numbered.
    const fit = (text: string | null | undefined, max: number, fallback: string): string => stripHtmlSingleLine(text, max) || fallback;
    const elements = slotList
        .filter((s) => s.parent_slot_id === null)
        .slice(0, OPERATION_TEXT_LIMITS.elements)
        .map((el, i) => {
            const seats = slotList
                .filter((s) => s.parent_slot_id === el.id)
                .slice(0, OPERATION_TEXT_LIMITS.seatsPerElement)
                .map((s, j) => {
                    const label = fit(s.label, ELEMENT_LABEL_MAX, `Seat ${j + 1}`);
                    // Cleaned as the settings' list is (seatRoleToStore), never collapsed: it must still match its label.
                    const role = seatRoleToStore(s.seat_role);
                    return { label, ...(role ? { role } : {}), ...(s.required_certification_id ? { requiredCertificationId: s.required_certification_id } : {}) };
                });
            return {
                label: fit(el.label, ELEMENT_LABEL_MAX, `Element ${i + 1}`),
                ...(el.ship_id ? { shipId: el.ship_id } : {}),
                ...(!seats.length && el.required_certification_id ? { requiredCertificationId: el.required_certification_id } : {}),
                ...(seats.length ? { seats } : {}),
            };
        });
    const opRow = (opRes.data ?? {}) as { roe?: string | null; comms_plan?: unknown };

    const startMs = opRes.data?.scheduled_start ? new Date(opRes.data.scheduled_start).getTime() : null;
    const offsetFor = (whenIso: string): number | undefined => {
        if (!startMs) return undefined;
        const ms = new Date(whenIso).getTime() - startMs;
        if (!Number.isFinite(ms)) return undefined;
        return Math.round(ms / 60000);
    };

    const phaseRows = phasesRes.data || [];
    const taskRows = tasksRes.data || [];
    const entryRows = entriesRes.data || [];

    const buildPhase = (name: string, source: { id?: number | null; description?: string | null; phase_type?: string | null; color?: string | null } | null): OperationTemplatePhase => {
        const phaseId = source?.id ?? null;
        const milestones: OperationTemplateMilestone[] = entryRows
            .filter(e => (e.phase_id ?? null) === phaseId)
            .map(e => {
                const m: OperationTemplateMilestone = { label: e.label };
                if (e.notes) m.notes = e.notes;
                const off = offsetFor(e.scheduled_time);
                if (off !== undefined) m.offsetMinutes = off;
                return m;
            });
        const tasks: OperationTemplateTask[] = taskRows
            .filter(t => (t.phase_id ?? null) === phaseId)
            .map(t => {
                const tk: OperationTemplateTask = { title: t.title };
                if (t.description) tk.description = t.description;
                if (t.task_type) tk.taskType = t.task_type;
                if (t.priority) tk.priority = t.priority as TaskPriority;
                return tk;
            });
        const out: OperationTemplatePhase = { name };
        if (source?.description) out.description = source.description;
        if (source?.phase_type) out.phaseType = source.phase_type as OperationTemplatePhase['phaseType'];
        if (source?.color) out.color = source.color;
        if (milestones.length) out.milestones = milestones;
        if (tasks.length) out.tasks = tasks;
        return out;
    };

    const phases: OperationTemplatePhase[] = [];
    const hasUnphased =
        taskRows.some(t => t.phase_id == null) ||
        entryRows.some(e => e.phase_id == null);
    if (hasUnphased) phases.push(buildPhase('General', null));
    for (const p of phaseRows) phases.push(buildPhase(p.name, p));

    // An older net the template rules would refuse (no name, a carrier this app no longer knows) is left
    // behind rather than failing the whole template.
    const commsPlan = (Array.isArray(opRow.comms_plan) ? opRow.comms_plan : []).flatMap((entry: unknown) => {
        try {
            return sanitizeCommsPlan([entry]);
        } catch {
            return [];
        }
    }).slice(0, COMMS_PLAN_MAX);

    return validateTemplatePayload({
        phases,
        // A template has no link rows and every operations:view holder reads it as it is stored, so the ROE's links go
        // into it as their kind words (no id, nid, title or words of a link), before the cut (no half token).
        ...(opRow.roe ? { roe: textForOutsiders(String(opRow.roe)).slice(0, TEMPLATE_ROE_MAX) } : {}),
        ...(commsPlan.length ? { commsPlan } : {}),
        ...(elements.length ? { elements } : {}),
    });
}

// ---------------------------------------------------------------------------
// Instantiate template onto a freshly-created operation
// ---------------------------------------------------------------------------
// Inserts the template's phases/milestones/tasks against the given operation
// id. Assumes the operation row already exists (template instantiation is a
// post-create step). When `scheduledStart` is supplied, milestones with an
// offsetMinutes are scheduled relative to it; milestones without an offset are
// inserted with status null (UI treats null as Pending) and no scheduled_time.
//
// scheduled_time is NOT NULL on operation_schedule_entries, so milestones that
// lack both a scheduled start and an offset are skipped — the template can't
// represent them as a real schedule entry yet. They will be re-introducible
// once the wizard adds optional-DTG support that sets schedule rows with
// nullable times.

export async function instantiateTemplateOnOperation(
    organizationId: string,
    operationId: string,
    templateId: number,
    options: { scheduledStart?: string | null } = {},
): Promise<{ phases: number; tasks: number; milestones: number }> {
    const tpl = await getOperationTemplate(organizationId, templateId);
    if (!tpl) throw new Error('Template not found.');
    return instantiatePayloadOnOperation(operationId, tpl.payload, options);
}

// Same instantiation logic as instantiateTemplateOnOperation, but operates on
// an in-memory payload (e.g. the wizard's inline phase tree). Public so the
// op-create path can use it without round-tripping through the templates table.
export async function instantiatePayloadOnOperation(
    operationId: string,
    payload: OperationTemplatePayload,
    options: { scheduledStart?: string | null } = {},
): Promise<{ phases: number; tasks: number; milestones: number }> {
    const tpl = { payload: validateTemplatePayload(payload) };
    const startMs = options.scheduledStart ? new Date(options.scheduledStart).getTime() : null;

    let phaseCount = 0;
    let taskCount = 0;
    let milestoneCount = 0;

    for (let i = 0; i < tpl.payload.phases.length; i++) {
        const tplPhase = tpl.payload.phases[i];

        const { data: phaseRow, error: phaseErr } = await supabase
            .from('operation_phases')
            .insert({
                operation_id: operationId,
                name: tplPhase.name,
                description: tplPhase.description || null,
                phase_type: tplPhase.phaseType || 'sequential',
                color: tplPhase.color || null,
                sort_order: i,
                status: 'Pending',
            })
            .select('id')
            .single();
        handleSupabaseError({ error: phaseErr, message: 'Failed to create phase from template' });
        const newPhaseId = phaseRow!.id;
        phaseCount++;

        if (tplPhase.tasks?.length) {
            const taskRows = tplPhase.tasks.map((t, ti) => ({
                operation_id: operationId,
                phase_id: newPhaseId,
                title: t.title,
                description: t.description || null,
                task_type: t.taskType || 'primary',
                priority: t.priority || 'Normal',
                status: 'Pending',
                sort_order: ti,
            }));
            const { error: taskErr } = await supabase.from('operation_tasks').insert(taskRows);
            handleSupabaseError({ error: taskErr, message: 'Failed to create tasks from template' });
            taskCount += taskRows.length;
        }

        if (tplPhase.milestones?.length) {
            // scheduled_time is currently NOT NULL — only milestones with an
            // offsetMinutes AND a scheduled start can be materialized today.
            // Other milestones are intentionally skipped (see comment above).
            const insertable = tplPhase.milestones
                .map((m, mi) => {
                    if (m.offsetMinutes === undefined || startMs === null) return null;
                    const when = new Date(startMs + m.offsetMinutes * 60000).toISOString();
                    return {
                        operation_id: operationId,
                        phase_id: newPhaseId,
                        label: m.label,
                        notes: m.notes || null,
                        scheduled_time: when,
                        sort_order: mi,
                    };
                })
                .filter((m): m is NonNullable<typeof m> => m !== null);
            if (insertable.length) {
                const { error: entryErr } = await supabase.from('operation_schedule_entries').insert(insertable);
                handleSupabaseError({ error: entryErr, message: 'Failed to create milestones from template' });
                milestoneCount += insertable.length;
            }
        }
    }

    return { phases: phaseCount, tasks: taskCount, milestones: milestoneCount };
}
