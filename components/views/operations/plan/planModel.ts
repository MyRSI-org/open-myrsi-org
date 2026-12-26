/**
 * The order's rules, pure (the Operations rework: the five order tabs S · M · E · A · C): the logged orders under
 * their headings once the order froze, the command list (an ORBAT tree drawn as a list), the places an operation
 * lists, and the location a save sends.
 */
import type {
    HydratedOperation, OperationCommandNode, OperationPhase, OperationScheduleEntry, OperationTask, OperationLogEntry, OperationLogisticsItem, OperationPayoutMode, OperationOrderSection,
} from '../../../../types';
import { ORDER_SECTIONS } from '../../../../lib/operations/phase';

/** A logged order's heading, in words. */
export const ORDER_SECTION_WORDS: Readonly<Record<OperationOrderSection, string>> = Object.freeze({
    situation: 'Situation',
    mission: 'Mission',
    execution: 'Execution',
    admin: 'Admin & Logistics',
    command: 'Command & Signal',
});

/** Every claimable seat's capacity, summed (a group slot of 10 is ten seats). */
export function seatCapacity(slots: HydratedOperation['shipSlots']): number {
    const list = slots ?? [];
    const parents = new Set(list.map((s) => s.parentSlotId).filter((v): v is number => typeof v === 'number'));
    return list.filter((s) => !parents.has(s.id)).reduce((n, s) => n + Math.max(1, Number(s.capacity) || 1), 0);
}

/** Who is on the roster without a seat (the seat board names them). */
export function inNoSeatCount(op: Pick<HydratedOperation, 'participants' | 'shipSlots'>): number {
    const seated = new Set((op.shipSlots ?? []).flatMap((s) => s.assignments.filter((a) => a.status === 'assigned').map((a) => a.userId)));
    return (op.participants ?? []).filter((p) => !p.timeLeft && !seated.has(p.userId)).length;
}

// ── The frozen order: logged orders under their headings ─────────────────────────────────────

/** Every ORDER line of the log, oldest first, by its heading. A line without a known heading sits under Execution. */
export function ordersBySection(log: readonly OperationLogEntry[] | null | undefined): Record<OperationOrderSection, OperationLogEntry[]> {
    const out = Object.fromEntries(ORDER_SECTIONS.map((s) => [s, [] as OperationLogEntry[]])) as Record<OperationOrderSection, OperationLogEntry[]>;
    const orders = (log ?? []).filter((l) => l.entryType === 'ORDER')
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id - b.id);
    for (const line of orders) {
        const section = line.section && (ORDER_SECTIONS as readonly string[]).includes(line.section) ? line.section : 'execution';
        out[section].push(line);
    }
    return out;
}

export const loggedOrderCount = (log: readonly OperationLogEntry[] | null | undefined): number =>
    (log ?? []).filter((l) => l.entryType === 'ORDER').length;

// ── The command list (1h's ORBAT column, as a list) ──────────────────────────────────────────────────

export interface CommandGroup {
    node: OperationCommandNode;
    /** Its descendants in tree order, each with its depth under the group (1 = a direct child). */
    rows: Array<{ node: OperationCommandNode; depth: number }>;
    /** Positions under it that someone holds, of all positions under it. */
    filled: number;
    positions: number;
}

const bySort = (a: OperationCommandNode, b: OperationCommandNode) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id - b.id;

/**
 * The tree as groups: each top-level node with its descendants listed beneath it. An orphan is a
 * top-level node, and so is the first node of a cycle no walk reached (a cycle has no root): nothing
 * the server sent is left off the list.
 */
export function commandGroups(nodes: readonly OperationCommandNode[] | null | undefined): CommandGroup[] {
    const list = [...(nodes ?? [])].sort(bySort);
    const ids = new Set(list.map((n) => n.id));
    const children = new Map<number, OperationCommandNode[]>();
    for (const n of list) {
        if (n.parentId != null && ids.has(n.parentId) && n.parentId !== n.id) {
            children.set(n.parentId, [...(children.get(n.parentId) ?? []), n]);
        }
    }
    const seen = new Set<number>();
    const groupOf = (root: OperationCommandNode): CommandGroup => {
        seen.add(root.id);
        const rows: CommandGroup['rows'] = [];
        const walk = (parent: number, depth: number) => {
            for (const child of children.get(parent) ?? []) {
                if (seen.has(child.id)) continue;
                seen.add(child.id);
                rows.push({ node: child, depth });
                walk(child.id, depth + 1);
            }
        };
        walk(root.id, 1);
        const positions = rows.filter((r) => r.node.nodeType === 'position');
        return { node: root, rows, filled: positions.filter((r) => r.node.assignedUserId != null || r.node.assignedUnitId != null).length, positions: positions.length };
    };
    const groups = list.filter((n) => n.parentId == null || !ids.has(n.parentId) || n.parentId === n.id).map(groupOf);
    for (const n of list) if (!seen.has(n.id)) groups.push(groupOf(n));
    return groups;
}

// ── Logistics ────────────────────────────────────────────────────────────────────────────────────

export const LOGISTICS_ICONS: Readonly<Record<string, string>> = Object.freeze({
    ammo: 'fa-burst', medical: 'fa-kit-medical', transport: 'fa-truck', fuel: 'fa-gas-pump', general: 'fa-box',
});

/** Needed vs fulfilled across every item, as a whole percentage (0 with nothing tracked). */
export function logisticsProgress(items: readonly OperationLogisticsItem[] | null | undefined): number {
    const list = items ?? [];
    const needed = list.reduce((n, i) => n + Math.max(0, i.quantityNeeded), 0);
    const done = list.reduce((n, i) => n + Math.max(0, Math.min(i.quantityFulfilled, i.quantityNeeded)), 0);
    return needed > 0 ? Math.round((done / needed) * 100) : 0;
}

// ── The Situation's facts ────────────────────────────────────────────────────────────────────────

export const PAYOUT_WORDS: Readonly<Record<OperationPayoutMode, string>> = Object.freeze({
    equal: 'Even split',
    weighted: 'Split by time',
    role: 'Split by role weight',
    custom: 'Custom split',
});

/** Who can see the operation (the Situation's facts): the clearance, the markers, the code, the allies. */
export function visibilityWords(op: Pick<HydratedOperation, 'clearanceLevel' | 'limitingMarkers' | 'isSpecial' | 'alliedOrgs'>): string[] {
    const out: string[] = [];
    if (op.clearanceLevel > 0) out.push(`Clearance ${op.clearanceLevel}+`);
    for (const m of op.limitingMarkers ?? []) out.push(m.code || m.name);
    if (op.isSpecial) out.push('Code required');
    for (const a of op.alliedOrgs ?? []) if (a.accepted) out.push(a.profile?.displayName || 'An allied org');
    return out;
}

/**
 * The places an operation lists (#13, #14): the primary first (its text, else the legacy location's name), then
 * the additional ones (their texts, else the legacy rows' names), each once and in order.
 */
export function placesOf(op: Pick<HydratedOperation, 'locationText' | 'location' | 'additionalLocationTexts' | 'additionalLocations'>): { primary: string | null; more: string[] } {
    const primary = (op.locationText || op.location?.name || '').trim() || null;
    const texts = (op.additionalLocationTexts ?? []).map((t) => (t ?? '').trim()).filter(Boolean);
    const legacy = (op.additionalLocations ?? []).map((l) => (l?.name ?? '').trim()).filter(Boolean);
    const seen = new Set(primary ? [primary] : []);
    const more: string[] = [];
    for (const p of texts.length > 0 ? texts : legacy) {
        if (seen.has(p)) continue;
        seen.add(p);
        more.push(p);
    }
    return { primary, more };
}

/** The additional places a save sends: trimmed, each once, none blank; null when the list did not change. */
export function placesPatch(seeded: readonly string[], edited: readonly string[]): { additionalLocationTexts: string[] } | Record<string, never> {
    const clean = (list: readonly string[]) => [...new Set(list.map((t) => t.trim()).filter(Boolean))];
    const next = clean(edited);
    const before = clean(seeded);
    return next.length === before.length && next.every((p, i) => p === before[i]) ? {} : { additionalLocationTexts: next };
}

// ── The location a save sends (moved here from the old Administer tab) ───────────────

/**
 * The location part of a save. The field is seeded with what the operation shows (`locationText`, else
 * the legacy location's name), so: unchanged → nothing is sent, and a legacy location stays as it is;
 * cleared → both the text and the legacy link are cleared; changed → the new text.
 */
export function locationPatch(seeded: string, edited: string): { locationText?: string | null; locationId?: null } {
    const next = edited.trim();
    if (next === seeded.trim()) return {};
    if (next === '') return { locationText: null, locationId: null };
    return { locationText: next };
}

// ── Execution: the phases with their tasks and milestones ─────────────────────────────────────────────

export interface PhaseGroup {
    phase: OperationPhase | null;
    tasks: OperationTask[];
    milestones: OperationScheduleEntry[];
}

const bySortOrder = <T extends { sortOrder: number; id: number }>(a: T, b: T) => a.sortOrder - b.sortOrder || a.id - b.id;

/** Phases in order, each with its tasks and milestones; work with no phase sits in a first "General" group. */
export function phaseGroupsOf(op: Pick<HydratedOperation, 'phases' | 'tasks' | 'scheduleEntries'>): PhaseGroup[] {
    const phases = [...(op.phases ?? [])].sort(bySortOrder);
    const tasks = op.tasks ?? [];
    const entries = op.scheduleEntries ?? [];
    const ids = new Set(phases.map((p) => p.id));
    const loose = { phase: null, tasks: tasks.filter((t) => t.phaseId == null || !ids.has(t.phaseId)).sort(bySortOrder), milestones: entries.filter((e) => e.phaseId == null || !ids.has(e.phaseId)).sort(bySortOrder) };
    const groups: PhaseGroup[] = phases.map((phase) => ({
        phase,
        tasks: tasks.filter((t) => t.phaseId === phase.id).sort(bySortOrder),
        milestones: entries.filter((e) => e.phaseId === phase.id).sort(bySortOrder),
    }));
    return loose.tasks.length > 0 || loose.milestones.length > 0 ? [loose, ...groups] : groups;
}

/** What a row act paints over the read until the next one: a row gone, or the phases in their new order. */
export type ExecPaint = { gone: true } | { order: number[] };

/** The read as painted: deleted rows gone (a deleted phase's tasks and milestones fall loose, as the server leaves them), the phases in the painted order. */
export function paintExecution(op: HydratedOperation, pending: ReadonlyMap<string, ExecPaint>): HydratedOperation {
    if (pending.size === 0) return op;
    const gone = (key: string) => { const p = pending.get(key); return !!p && 'gone' in p; };
    const order = pending.get('phases');
    const ranked = order && 'order' in order ? order.order : null;
    return {
        ...op,
        phases: (op.phases ?? []).filter((p) => !gone(`phase:${p.id}`)).map((p) => (ranked && ranked.includes(p.id) ? { ...p, sortOrder: ranked.indexOf(p.id) } : p)),
        tasks: (op.tasks ?? []).filter((t) => !gone(`task:${t.id}`)),
        scheduleEntries: (op.scheduleEntries ?? []).filter((e) => !gone(`milestone:${e.id}`)),
    };
}
