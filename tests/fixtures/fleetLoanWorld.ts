// A borrower who keeps a hangar but cannot read the fleet (fleet:manage_own only), one suspended from borrowing, one who
// left, one whose role keeps no hangar. `HANGAR` is who holds fleet:manage_own (the tests' userHoldsPermission): the
// Client (12) is in it on purpose, so a Client borrower is refused by the Client ROLE ID, never by what the role holds.
import type { FakeFleetDb, Row } from './fleetDb';
import { seedWorld, ORG, M as BASE, isoIn, DAY } from './fleetWorld';
import { RenderableDenial, SecurityDenial } from '../../lib/errors';

export * from './fleetWorld';

export const L = { ...BASE, borrower: 14, suspended: 15, departed: 16, noHangar: 17 } as const;
export const HANGAR = new Set<number>([BASE.owner, BASE.peer, BASE.officer, BASE.admin, BASE.client, 14, 15, 16]);

const actor = (id: number, permissions: string[]) => ({ id, permissions, organizationId: ORG, clearanceLevel: { level: 0 }, limitingMarkers: [] as Array<{ id: number }>, timezone: 'UTC', dateFormat: null });
/** Keeps a hangar, reads no fleet: only a loan opens another member's hull to them. */
export const BORROWER = actor(14, ['fleet:manage_own']);
/** fleet:manage without fleet:manage_own: sees every can flag hidden (the both-permissions rule). */
export const STAFF_ONLY = actor(BASE.officer, ['fleet:view', 'fleet:manage', 'operations:view']);

/**
 * A carried loan, as 039's backfill writes one for a Lent out marker it found: fleet_lend's `unrecorded` source (no
 * borrower, no due date, no hold).
 */
export async function carry(db: FakeFleetDb, actorId: number, userShipId: number): Promise<string> {
    const client = db.client as { rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }> };
    const { data, error } = await client.rpc('fleet_lend', {
        p_org: ORG, p_ship: userShipId, p_source: 'unrecorded', p_borrower: null,
        p_partner_org: null, p_partner_label: null, p_term: null, p_due_at: null, p_note: null, p_actor: actorId,
    });
    if (error) throw new Error(`carry: ${JSON.stringify(error)}`);
    return String(data);
}

export function seedLoanWorld(db: FakeFleetDb): void {
    seedWorld(db);
    db.tables.users.push(
        { id: 14, organization_id: ORG, name: 'Bea Borrow', avatar_url: null, role_id: 2, deleted_at: null, rsi_handle: 'bea', departed_at: null },
        { id: 15, organization_id: ORG, name: 'Sid Suspended', avatar_url: null, role_id: 2, deleted_at: null, rsi_handle: 'sid', departed_at: null },
        { id: 16, organization_id: ORG, name: 'Dee Departed', avatar_url: null, role_id: 2, deleted_at: null, rsi_handle: 'dee', departed_at: isoIn(-DAY) },
        { id: 17, organization_id: ORG, name: 'Nat Nohangar', avatar_url: null, role_id: 2, deleted_at: null, rsi_handle: 'nat', departed_at: null },
    );
    db.tables.fleet_loans = [];
    db.tables.fleet_repairs = [];
    db.tables.member_suspensions = [];
    db.tables.settings = [];
}

/** What a refusal says: its class, client code and words. */
export async function refusalOf(p: Promise<unknown>): Promise<{ kind: string; code: string | null; status: number | null; words: string }> {
    try { await p; } catch (e) {
        if (e instanceof RenderableDenial) return { kind: 'renderable', code: e.clientCode, status: e.httpStatus, words: e.message };
        if (e instanceof SecurityDenial) return { kind: 'security', code: null, status: null, words: e.message };
        return { kind: 'error', code: null, status: null, words: e instanceof Error ? e.message : String(e) };
    }
    throw new Error('expected a refusal, but it was allowed');
}

export const due = (days: number): string => isoIn(days * DAY);
export const openLoans = (db: FakeFleetDb): Row[] => (db.tables.fleet_loans ?? []).filter((l) => l.returned_at === null);
export const loanHolds = (db: FakeFleetDb): Row[] => (db.tables.fleet_bookings ?? []).filter((b) => b.holder_kind === 'loan');
export const rpcCalls = (db: FakeFleetDb, fn?: string): number => db.calls.filter((c) => (fn ? c.table === `rpc:${fn}` : c.table.startsWith('rpc:'))).length;
