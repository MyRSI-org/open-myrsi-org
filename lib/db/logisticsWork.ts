// Who is doing the work.
//
// Counts of signed acts per member over the last 30 days (019 logistics_work, exact SQL), listed by name, never
// ranked. Each feature's part goes only to its managers: kit to qm:manage, stock and withdrawals to warehouse:manage,
// crafts to blueprint:manage — each only while its module is on. A failed read throws.

import { supabase, handleSupabaseError, isModuleOn } from './common.js';
import { permissionSatisfied } from '../permissionImplications.js';
import type { LogisticsWork, LogisticsWorkKind, LogisticsWorkRow } from '../../types.js';

export const WORK_WINDOW_DAYS = 30;

const KIND_GATE: Readonly<Record<LogisticsWorkKind, { permission: string; module: string }>> = {
    kit_issued: { permission: 'qm:manage', module: 'quartermaster' },
    kit_returned: { permission: 'qm:manage', module: 'quartermaster' },
    kit_written_off: { permission: 'qm:manage', module: 'quartermaster' },
    kit_declined: { permission: 'qm:manage', module: 'quartermaster' },
    kit_counted: { permission: 'qm:manage', module: 'quartermaster' },
    stock_moved: { permission: 'warehouse:manage', module: 'warehouse' },
    withdrawal_decided: { permission: 'warehouse:manage', module: 'warehouse' },
    craft_delivered: { permission: 'blueprint:manage', module: 'blueprints' },
};

/** The kinds this viewer may read (permission and module); empty means the subset has nothing for them. */
export async function readableWorkKinds(organizationId: string, permissions: readonly string[] | null | undefined): Promise<LogisticsWorkKind[]> {
    const on = new Map<string, boolean>();
    const out: LogisticsWorkKind[] = [];
    for (const [kind, gate] of Object.entries(KIND_GATE) as Array<[LogisticsWorkKind, { permission: string; module: string }]>) {
        if (!permissionSatisfied(permissions, gate.permission)) continue;
        if (!on.has(gate.module)) on.set(gate.module, await isModuleOn(organizationId, gate.module));
        if (on.get(gate.module)) out.push(kind);
    }
    return out;
}

/** The work, by member, for the kinds given. Members are this org's; a departed member keeps their name. */
export async function readLogisticsWork(organizationId: string, kinds: readonly LogisticsWorkKind[]): Promise<LogisticsWork> {
    if (!organizationId) throw new Error('readLogisticsWork: organizationId is required');
    const since = new Date(Date.now() - WORK_WINDOW_DAYS * 86_400_000).toISOString();
    if (kinds.length === 0) return { since, rows: [], kinds: [] };
    const { data, error } = await supabase.rpc('logistics_work', { p_org: organizationId, p_since: since });
    handleSupabaseError({ error, message: 'Failed to count the logistics work' });
    const wanted = new Set<string>(kinds);
    const byUser = new Map<number, Partial<Record<LogisticsWorkKind, number>>>();
    for (const r of (data ?? []) as Array<{ user_id: number | null; kind: string; acts: number }>) {
        if (r.user_id === null || !wanted.has(r.kind)) continue;
        const acts = byUser.get(r.user_id) ?? {};
        acts[r.kind as LogisticsWorkKind] = (acts[r.kind as LogisticsWorkKind] ?? 0) + Number(r.acts);
        byUser.set(r.user_id, acts);
    }
    const ids = [...byUser.keys()];
    const names = new Map<number, string>();
    for (let i = 0; i < ids.length; i += 200) {
        const chunk = ids.slice(i, i + 200);
        const { data: users, error: ue } = await supabase.from('users').select('id, name')
            .eq('organization_id', organizationId).in('id', chunk).limit(chunk.length);
        handleSupabaseError({ error: ue, message: 'Failed to load the names' });
        for (const u of (users ?? []) as Array<{ id: number; name: string }>) names.set(u.id, u.name);
    }
    const rows: LogisticsWorkRow[] = ids
        .filter((id) => names.has(id))
        .map((id) => ({ userId: id, name: names.get(id) as string, acts: byUser.get(id) ?? {} }))
        .sort((a, b) => a.name.localeCompare(b.name) || a.userId - b.userId);
    return { since, rows, kinds: [...kinds] };
}
