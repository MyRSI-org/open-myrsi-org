// Every one is `admin:` (a PROTECTED prefix), mapped in api/services.ts fullPermissionMap, and refused to a Client
// by the system Client ROLE ID above the permission gate (CLIENT_DENIED_ACTIONS takes every name below). None is
// feature-gated: positions moved OFF the HR switch, and Structure, Data & maintenance and the set-up list belong to
// no module.
//
// Each handler hands NAMED fields to its writer, and the writer asserts every id it is handed is this org's before
// it writes (lib/db/structure.ts). `userId` / `user` are the dispatcher's forced caller; `organizationId` is the
// resolved tenant.
//
// A MALFORMED field (a string where an id goes, an id of 0, a window off the list, a list that is not one) is a
// BadRequest: 400 with the same words the writer would give, and no security-audit line — it is not an authorization
// event. A well-formed id the org does not hold still reaches the writer, which refuses it as a SecurityDenial
// (`authz.cross_org.denied`, audited). Both say the same words, so the answer tells a prober nothing.

import * as db from '../../lib/db.js';
import { normalizeOrder } from '../../lib/db/reorder.js';
import { parseRequirements } from '../../lib/structure/requirements.js';
import { parseAdvertise, parseWant } from '../../lib/vacancies.js';
import { isPurgeTargetId, isPurgeWindow } from '../../lib/console/purgeTargets.js';
import { intelReaderOf } from '../../lib/intelReader.js';
import { isSetupDecisionKey } from '../../lib/adminConsole/setupDecisions.js';
import { BadRequest } from './badRequest.js';
import { callerWordsOf } from '../../lib/errors.js';
import type { User } from '../../types.js';

interface OrgScoped { organizationId: string }

interface PositionPayload extends OrgScoped {
    name?: unknown;
    description?: unknown;
    icon?: unknown;
    unitId?: unknown;
    minRankId?: unknown;
    requirements?: unknown;
    want?: unknown;
    advertise?: unknown;
}
interface PositionTargetPayload extends PositionPayload { positionId: unknown; baseRequirements?: unknown }
interface PreviewPayload extends OrgScoped { positionId: unknown; proposed?: { unitId?: unknown; minRankId?: unknown; requirements?: unknown } | null }
interface ReorderPayload extends OrgScoped { ids: unknown; baseIds?: unknown; parentId?: unknown }
/** `user`: the gate's resolved member (the dispatcher's), read as Intelligence reads them for the advisories. */
interface PurgePayload extends OrgScoped { userId: number; user?: User | null; target: unknown; olderThanDays: unknown; phrase?: unknown }
interface AnswerPayload extends OrgScoped { user: User; key: unknown }

const isId = (v: unknown): boolean => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** A required id: present and well-formed, or 400 with the writer's words. */
function requiredId(v: unknown, words: string): unknown {
    if (!isId(v)) throw new BadRequest(words);
    return v;
}
/** An optional binding: absent (not sent), null (clear) or a well-formed id — else 400 with the writer's words. */
function bindingId(v: unknown, words: string): unknown {
    if (v === undefined || v === null) return v;
    return requiredId(v, words);
}
/** A pure check's refusal (a requirement list, an ordered list) as a 400 with its own words. */
function wellFormed<T>(check: () => T): T {
    try {
        return check();
    } catch (err) {
        throw new BadRequest(callerWordsOf(err, 'That request is not one.'));
    }
}
/** A requirement list as sent: absent, or one parseRequirements accepts (its ids are asserted in-org by the writer). */
function requirementsOf(v: unknown): unknown {
    if (v === undefined) return v;
    wellFormed(() => parseRequirements(v));
    return v;
}
function positionFields(p: PositionPayload) {
    return {
        name: p.name,
        description: p.description,
        icon: p.icon,
        unitId: bindingId(p.unitId, db.UNIT_NOT_IN_ORG),
        minRankId: bindingId(p.minRankId, db.RANK_NOT_IN_ORG),
        requirements: requirementsOf(p.requirements),
        // Absent = unchanged; malformed = 400 with the writer's words.
        want: wellFormed(() => parseWant(p.want)),
        advertise: wellFormed(() => parseAdvertise(p.advertise)),
    };
}
/** The order a move was made from: absent (an older page), or a list as an order is, else 400 in words. */
function baseOrder(v: unknown, noun: typeof db.RANKS_NOUN): number[] | undefined {
    if (v === undefined) return undefined;
    try {
        return normalizeOrder(v, noun, db.STRUCTURE_REORDER_MAX);
    } catch {
        throw new BadRequest(`The order of ${noun.many} this move was made from is not one. Reload and try again.`);
    }
}
function purgeFields(p: PurgePayload): { target: unknown; olderThanDays: unknown } {
    if (!isPurgeTargetId(p.target)) throw new BadRequest('Select what to delete.');
    if (!isPurgeWindow(p.olderThanDays)) throw new BadRequest('Select an age: 30, 90, 180, 365 or 730 days.');
    return { target: p.target, olderThanDays: p.olderThanDays };
}

export const consoleActions = {
    // --- Positions (Structure › Positions; hr:manage:positions, no module switch) ---
    'admin:create_position': (p: PositionPayload) =>
        db.createPosition(p.organizationId, positionFields(p)),
    // A new requirement list is a compare-and-set on the one the editor loaded: `baseRequirements` comes with it.
    'admin:update_position': (p: PositionTargetPayload) => {
        const positionId = requiredId(p.positionId, db.POSITION_NOT_IN_ORG);
        const fields = positionFields(p);
        if (fields.requirements === undefined) return db.updatePosition(p.organizationId, positionId, fields);
        if (p.baseRequirements === undefined) throw new BadRequest(db.REQUIREMENTS_BASE_WORDS);
        return db.updatePosition(p.organizationId, positionId, { ...fields, baseRequirements: requirementsOf(p.baseRequirements) });
    },
    'admin:delete_position': ({ organizationId, positionId }: PositionTargetPayload) =>
        db.deletePositionChecked(organizationId, requiredId(positionId, db.POSITION_NOT_IN_ORG)),
    // Who a changed bar leaves below it, named, before the save. Writes nothing.
    'admin:preview_position_requirements': ({ organizationId, positionId, proposed }: PreviewPayload) => {
        const bar = proposed ?? null;
        return db.previewPositionRequirements(organizationId, requiredId(positionId, db.POSITION_NOT_IN_ORG), bar === null ? null : {
            unitId: bindingId(bar.unitId, db.UNIT_NOT_IN_ORG),
            minRankId: bindingId(bar.minRankId, db.RANK_NOT_IN_ORG),
            requirements: requirementsOf(bar.requirements),
        });
    },

    // --- Order (drag and keyboard both call these; 409 STALE_LIST on a changed set or order) ---
    'admin:reorder_ranks': ({ organizationId, ids, baseIds }: ReorderPayload) =>
        db.reorderRanks(organizationId, wellFormed(() => normalizeOrder(ids, db.RANKS_NOUN, db.STRUCTURE_REORDER_MAX)), baseOrder(baseIds, db.RANKS_NOUN)),
    'admin:reorder_units': ({ organizationId, ids, baseIds, parentId }: ReorderPayload) =>
        db.reorderUnits(organizationId, wellFormed(() => normalizeOrder(ids, db.UNITS_NOUN, db.STRUCTURE_REORDER_MAX)), bindingId(parentId, db.UNIT_NOT_IN_ORG), baseOrder(baseIds, db.UNITS_NOUN)),

    // --- Deleting old records ---
    'admin:data_purge_preview': (p: PurgePayload) => {
        const { target, olderThanDays } = purgeFields(p);
        return db.previewPurge(p.organizationId, target, olderThanDays, Date.now(), intelReaderOf(p.user));
    },
    'admin:data_purge': (p: PurgePayload) => {
        const { target, olderThanDays } = purgeFields(p);
        return db.runPurge(p.organizationId, p.userId, target, olderThanDays, p.phrase, Date.now(), intelReaderOf(p.user));
    },

    // --- The owner's set-up list: "looked at this, keep it" ---
    'admin:answer_setup': ({ organizationId, user, key }: AnswerPayload) => {
        if (!isSetupDecisionKey(key)) throw new BadRequest('That is not on the set-up list.');
        return db.answerSetupDecision(organizationId, { id: user.id, permissions: user.permissions }, key);
    },
    // Openings' advertising prompt kept: that one set-up row, on its own permission (hr:manage:positions).
    'admin:keep_advertising': ({ organizationId, user }: AnswerPayload) =>
        db.keepPositionAdvertising(organizationId, { id: user.id, permissions: user.permissions }),
};

/** Every console action's name — each refused to a Client (api/services.ts CLIENT_DENIED_ACTIONS). */
export const CONSOLE_ACTION_NAMES: readonly string[] = Object.freeze(Object.keys(consoleActions));
