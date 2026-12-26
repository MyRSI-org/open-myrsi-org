import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A list label and a typed seat role, written through the three paths, match
// =============================================================================
// By role weight weighs a member by their seat's role matched to the org's list (lib/operations/splitBasis.ts roleWeightOf:
// case-folded, outer spaces trimmed; the SQL matches no label, it checks the basis the app sends). So the three writers of
// those words must clean them the same way, or a member silently weighs ×1: the settings' list (updateOperationsConfig),
// the slot editor (addShipSlot / updateShipSlot, and the create intake through it) and a template (validateTemplatePayload
// when one is saved; extractTemplatePayloadFromOperation when one is taken from an operation). All three use seatRoleText:
// HTML and control characters out, line breaks and tabs to one space, the outer spaces trimmed, inner spaces kept. Each
// role below is written the same way at both ends and must come back from the basis at the list's weight, never ×1.

const ORG = 'org-seat-role-writers';
const h = vi.hoisted(() => ({
    stored: undefined as unknown,
    inserts: [] as Array<Record<string, unknown>>,
    updates: [] as Array<Record<string, unknown>>,
    slotRows: [] as unknown[],
}));
vi.mock('../lib/supabaseServer.js', () => {
    const from = (table: string) => {
        let inserted: Record<string, unknown> | null = null;
        // The settings write answers the row it wrote.
        const rows = (): unknown[] => (table === 'operation_ship_slots' ? h.slotRows : table === 'settings' ? [{ key: 'operationsConfig' }] : []);
        const b: Record<string, unknown> = {
            select: () => b, eq: () => b, order: () => b, limit: () => b, range: () => b, is: () => b, gt: () => b,
            insert: (row: Record<string, unknown>) => { if (table === 'operation_ship_slots') h.inserts.push(row); inserted = row; return b; },
            update: (row: Record<string, unknown>) => { if (table === 'operation_ship_slots') h.updates.push(row); if (table === 'settings') h.stored = row.value; return b; },
            upsert: (row: Record<string, unknown>) => { if (table === 'settings') h.stored = row.value; return b; },
            // The settings row; or the create intake's parent check (a top-level element of this operation).
            maybeSingle: async () => ({
                data: table === 'settings' ? (h.stored === undefined ? null : { value: h.stored }) : table === 'operation_ship_slots' ? { id: 1, parent_slot_id: null } : null,
                error: null,
            }),
            single: async () => ({
                data: inserted ? { id: h.inserts.length, ...inserted } : table === 'operations' ? { id: 'op-1', scheduled_start: null, roe: null, comms_plan: null } : null,
                error: null,
            }),
            then: (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(ok, ko),
        };
        return b;
    };
    return {
        supabase: { from, rpc: async () => ({ data: null, error: null }), channel: () => ({ httpSend: async () => ({ success: true }) }), removeChannel: () => undefined },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/cache.js', () => ({
    cache: { get: () => undefined, set: () => undefined, delete: () => undefined, invalidate: () => undefined, invalidatePrefix: () => undefined },
    TTL: new Proxy({}, { get: () => 1000 }),
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: () => undefined, sendPushToStaff: () => undefined, sendPushToCommand: () => undefined }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { updateOperationsConfig, addShipSlot, updateShipSlot, createOperationElements } = await import('../lib/db/ops');
const { extractTemplatePayloadFromOperation } = await import('../lib/db/operation-templates');
const { validateTemplatePayload } = await import('../lib/operation-template-validate');
const { roleWeightOf, seatRoleWords, seatRolesOf } = await import('../lib/operations/splitBasis');

/** The same words at both ends, as someone might type or paste them. */
const WRITTEN = [
    '  Lead  Pilot ',      // two inner spaces: a template used to collapse them
    '<b>Gunner</b>',       // a tag: the slot editor used to keep it
    'Medic\tlead',         // a tab: the slot editor used to keep it
    'Turret\r\n',          // a line break at the end
    'Eng\u0007ineer',      // a control character
];

beforeEach(() => {
    h.stored = undefined;
    h.inserts = [];
    h.updates = [];
    h.slotRows = [];
});

/** What each writer stored for `raw`, in the order the basis would read them. */
async function storedBy(raw: string): Promise<Record<string, unknown>> {
    await addShipSlot('op-1', { label: 'Seat 1', seatRole: raw });
    const added = h.inserts.at(-1)?.seat_role;
    // The change answers success only for a seat of this operation, so the seat is there while it writes.
    h.slotRows = [{ id: 31, parent_slot_id: 3 }];
    await updateShipSlot(31, { seatRole: raw }, 'op-1', ORG);
    h.slotRows = [];
    const changed = h.updates.at(-1)?.seat_role;
    await createOperationElements('op-1', [{ label: 'Nightjar', seats: [{ label: 'Seat 1', role: raw }] }]);
    const intake = h.inserts.at(-1)?.seat_role;
    const saved = validateTemplatePayload({ phases: [], elements: [{ label: 'Nightjar', seats: [{ label: 'Seat 1', role: raw }] }] });
    h.slotRows = [
        { id: 3, parent_slot_id: null, label: 'Nightjar', seat_role: null, ship_id: null, sort_order: 0 },
        { id: 31, parent_slot_id: 3, label: 'Seat 1', seat_role: raw, ship_id: null, sort_order: 0 },
    ];
    const taken = await extractTemplatePayloadFromOperation(ORG, 'op-1');
    return {
        'slot editor (add)': added,
        'slot editor (change)': changed,
        'create intake': intake,
        'template (saved)': saved.elements?.[0]?.seats?.[0]?.role,
        'template (from an operation)': taken.elements?.[0]?.seats?.[0]?.role,
    };
}

describe('a list label and a typed role written the same way match through every writer', () => {
    it.each(WRITTEN)('%j weighs the list\'s ×1.5 whichever path wrote the seat', async (raw) => {
        await updateOperationsConfig(ORG, { seatRoles: [{ label: raw, tenths: 15 }] }, 1);
        const list = seatRolesOf((h.stored as { seatRoles?: unknown }).seatRoles);
        expect(list).not.toBeNull();
        const label = list![0]!.label;
        const byPath = await storedBy(raw);
        for (const [path, role] of Object.entries(byPath)) {
            // As the basis reads a seat (seatRoleWords) and weighs it (roleWeightOf): the list's weight and its label.
            expect({ path, ...roleWeightOf(seatRoleWords(role as string | null), list!) }).toEqual({ path, tenths: 15, role: label });
        }
    });

    it('a role with nothing left once cleaned is no role on every path, never an empty string', async () => {
        const byPath = await storedBy('  <i></i>\t ');
        for (const [path, role] of Object.entries(byPath)) expect({ path, role: role ?? null }).toEqual({ path, role: null });
    });
});
