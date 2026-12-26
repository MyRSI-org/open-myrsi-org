// NEEDS HAULING and ORG CAN CREW on a withdrawal. A linkage reads across a boundary and never writes across one: this is a count read
// of the Fleet register, never crew test 4 and never a hull. Counts and one model's name go out; no hull's name, no owner, nothing a
// private hull could be placed by. Fleet off: no read of the register at all, so nothing names a module that is off. No fleet:view:
// the crew half is dropped (the runs stay, a class and a number). A read that fails is Unavailable, never 0.

import { supabase, handleSupabaseError, moduleSwitchOf } from './common.js';
import { readHaulHulls, reachableByOthers, ownerExcluded, requireClientRoleId } from './fleetFilters.js';
import { toWithdrawalHaulLine, type WithdrawalHaulRowEmbed } from './mappers.js';
import { BadRequest } from '../../api/actions/badRequest.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { requireUuid } from '../pgrest.js';
import { conditionOf } from '../fleet/condition.js';
import { haulClassOf, haulRuns, haulScu, type HaulClass } from '../logistics/haul.js';
import { HAUL_REQUESTS_MAX } from '../logistics/rules.js';
import { log as baseLog } from '../log.js';
import type { WithdrawalHaul } from '../../types.js';

const log = baseLog.child({ module: 'db.warehouseHaul' });

const HAUL_REQUEST_SELECT = `id, requested_quantity, approved_quantity,
    stock:warehouse_stock!warehouse_requests_stock_id_fkey(catalog:warehouse_catalog(unit))`;

/** The largest cargo class on the register, or null when none carries cargo. Throws when the register cannot be read whole. */
async function readRegisterClass(organizationId: string): Promise<HaulClass | null> {
    const [rows, clientRoleId] = await Promise.all([readHaulHulls(organizationId), requireClientRoleId(organizationId)]);
    return haulClassOf(rows.filter((r) => !ownerExcluded(r, clientRoleId)).map((r) => ({
        shipId: r.ship?.id ?? null,
        className: r.ship?.name ?? null,
        cargoCapacity: r.ship?.cargo_capacity ?? null,
        isPrivate: !reachableByOthers(r),
        flyable: conditionOf(r) === 'flyable',
    })));
}

/**
 * `warehouse:get_haul` (warehouse:manage): at most HAUL_REQUESTS_MAX withdrawals of this org (an id the org does not hold gets no row).
 * Rows in the order asked. The withdrawals' own read failing throws, so the screen says Unavailable.
 */
export async function readWithdrawalHaul(organizationId: string, viewer: { permissions?: readonly string[] | null } | null | undefined, rawIds: unknown): Promise<WithdrawalHaul> {
    if (!organizationId) throw new Error('readWithdrawalHaul: organizationId is required');
    if (!Array.isArray(rawIds)) throw new BadRequest('Say which withdrawals.');
    if (rawIds.length > HAUL_REQUESTS_MAX) throw new BadRequest(`Ask about at most ${HAUL_REQUESTS_MAX} withdrawals at once.`);
    let ids: string[];
    try { ids = [...new Set(rawIds.map((id) => requireUuid(id, 'requestId')))]; } catch { throw new BadRequest('A withdrawal could not be read.'); }

    let lines: ReturnType<typeof toWithdrawalHaulLine>[] = [];
    if (ids.length > 0) {
        const { data, error } = await supabase.from('warehouse_requests').select(HAUL_REQUEST_SELECT)
            .eq('organization_id', organizationId).in('id', ids).limit(HAUL_REQUESTS_MAX);
        handleSupabaseError({ error, message: 'Failed to load the withdrawals' });
        const found = new Map(((data ?? []) as unknown as WithdrawalHaulRowEmbed[]).map((r) => [r.id, toWithdrawalHaulLine(r)]));
        lines = ids.flatMap((id) => { const l = found.get(id); return l ? [l] : []; });
    }

    // A switch that could not be read is "could not tell", never "off".
    const fleetOn = await moduleSwitchOf(organizationId, 'fleet').catch((err: unknown) => {
        log.warn('haul: the Fleet switch could not be read', { organizationId, err });
        return null;
    });
    const mayCrew = permissionSatisfied(viewer?.permissions, 'fleet:view');

    if (fleetOn === false) {
        return { rows: lines.map((l) => ({ requestId: l.requestId, scu: haulScu(l.quantity, l.unit), runs: null })) };
    }
    let cls: HaulClass | null = null;
    let known = false;
    if (fleetOn === true) {
        try {
            cls = await readRegisterClass(organizationId);
            known = true;
        } catch (err) {
            log.warn('haul: the register could not be read', { organizationId, err });
        }
    }
    return {
        rows: lines.map((l) => {
            const scu = haulScu(l.quantity, l.unit);
            return { requestId: l.requestId, scu, runs: haulRuns(scu, cls?.capacity ?? null) };
        }),
        haulClass: known ? { state: 'ok', data: cls ? { name: cls.name, capacity: cls.capacity } : null } : { state: 'unavailable' },
        ...(mayCrew ? { crew: known ? { state: 'ok' as const, data: { flyable: cls?.flyable ?? 0 } } : { state: 'unavailable' as const } } : {}),
    };
}
